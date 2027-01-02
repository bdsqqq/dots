import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import "primitives/FrameLogic.js" as Logic

ShellCase {
    id: test
    name: "stream"
    property var commands: []
    readonly property var stream: shell?.data.find(d => "stripFor" in d) ?? null
    function initTestCase() {
        Quickshell.navigation = "1"
        Quickshell.edgeStream = "1"
        Quickshell.run = p => {
            if (p.command?.[0] === "niri") commands = commands.concat([p.command[3]])
        }
    }

    function connect(full = true) {
        commands = []
        shell.niriState.fullscreen = full
        verify(!shell.edgeStreamReady)
        compare(stream.socket.requests, ['"ShellEdgeStream"\n'])
        feed('{"Ok":')
        verify(!shell.edgeStreamReady)
        feed('"Handled"}\n')
        verify(shell.edgeStreamReady)
    }
    function feed(data) { stream.socket.parser.read(data) }
    function event(phase, x, y, timeMs, seq = 1, extra = {}) {
        return JSON.stringify(Object.assign({phase, x, y, timeMs, seq, output: "eDP-1", width: 1280, height: 800, scale: 1.25}, extra)) + "\n"
    }
    function nav() { return host("edge-feedback") }

    function test_disabled_data() { return [{tag:"navigation", nav:"0", stream:"1"}, {tag:"stream", nav:"1", stream:"0"}] }
    function test_disabled(d) {
        try {
            Quickshell.navigation = d.nav
            Quickshell.edgeStream = d.stream
            tryVerify(() => !stream.socket.connected)
            verify(!shell.edgeStreamReady)
            ipc("edge", "fallback", "topLeft")
            verify(shell.barVisible)
        } finally {
            Quickshell.edgeStream = "1"
            Quickshell.navigation = "1"
        }
    }
    function test_backoff() {
        feed('{"Err":"unsupported"}\n')
        tryVerify(() => !shell.edgeStreamReady && !stream.socket.connected)
        compare(stream.delay, 500)
        tryVerify(() => stream.socket.connected)
        feed('{"Err":"unknown request"}\n')
        compare(stream.delay, 1000)
        compare(stream.socket.requests.length, 2)
    }
    function test_unlock_backoff() {
        stream.delay = 30000
        connect()
        compare(stream.delay, 0)
        stream.socket.connected = false
        compare(stream.delay, 500)
        tryVerify(() => stream.socket.connected)
        feed('{"Err":"locked"}\n')
        compare(stream.delay, 1000)
        tryVerify(() => !stream.socket.connected)
        tryVerify(() => stream.socket.connected)
        feed('{"Err":"locked"}\n')
        compare(stream.delay, 1000)
        tryVerify(() => !stream.socket.connected)
        shell.niriState.monitorsOn = false
        verify(!stream.retry.running)
        shell.niriState.monitorsOn = true
        verify(stream.socket.connected)
        compare(stream.socket.requests.length, 4)
        verify(!shell.edgeStreamReady)
        feed('{"Ok":"Handled"}\n')
        compare(stream.delay, 0)
        verify(!stream.retry.running && !stream.handshake.running)
    }
    function test_overflow() {
        connect()
        feed(event("down", 10, 300, 10) + "x".repeat(1025))
        tryVerify(() => !shell.edgeStreamReady && !stream.socket.connected)
        compare(nav().nav.swipe.fingers, 0)
    }
    function test_taps() {
        connect()
        for (const [seq, x, y] of [[1, 3, 5], [2, 500, 7], [3, 1276, 1], [4, 1276, 300], [5, 1, 300], [6, 500, 798]]) {
            compare(at(x, y), "")
            feed(event("down", x, y, 100, seq) + event("up", x, y, 170, seq))
        }
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        verify(!shell.barVisible)
        compare(commands, [])
    }

    function test_native_corner_priority() {
        connect(false)
        let seq = 0
        for (const [x, y, zone, nearest] of [
            [4, 4, "topLeft"], [1276, 4, "topRight"], [4, 796, "bottom"], [1276, 796, "bottom"],
            [4, 35, "left"], [1276, 35, "right"], [4, 765, "left"], [1276, 765, "right"],
            [4, 8, "left"], [1272, 8, "right", "topRight"], [4, 792, "bottom", "left"], [1276, 792, "bottom", "right"]
        ]) {
            shell.niriState.fullscreen = false
            compare(under(x, y).map(h => h.name), ["edge:" + zone])
            shell.niriState.fullscreen = true
            compare(at(x, y), "")
            feed(event("down", x, y, 100, ++seq))
            compare(stream.contact.strip.zone, nearest ?? zone)
            feed(event("up", x, y, 120, seq))
        }
        for (const [x, y, zone] of [[15, 35, "left"], [1260, 35, "right"], [15, 765, "left"], [1260, 765, "right"]]) {
            feed(event("down", x, y, 100, ++seq))
            compare(stream.contact.strip.zone, zone)
            feed(event("up", x, y, 120, seq))
        }
        compare(commands, [])
    }
    function test_corner_routes_data() {
        return [
            { tag: "upper-right native", native: true, x: 1276, y: 4, dx: -230, dy: 3, owner: "center" },
            { tag: "upper-right exact", x: 1280, y: 0, dx: -230, dy: 0, owner: "center" },
            { tag: "upper-right desktop at 50px", desktop: true, x: 1240, y: 22, dx: -230, dy: 0, owner: "center" },
            { tag: "outside right band", x: 1239, y: 22, dx: -230, dy: 0 },
            { tag: "upper-right tie", native: true, x: 1276, y: 4, dx: -230, dy: 230, owner: "controls" },
            { tag: "upper-right down then left", x: 1276, y: 4, via: [1276, 32], dx: -330, dy: 200, owner: "controls" },
            { tag: "right near bottom", native: true, x: 1276, y: 775, dx: -230, dy: 0, owner: "center" },
            { tag: "bottom-right native", native: true, x: 1276, y: 796, dx: -230, dy: 0, action: "focus-column-right" },
            { tag: "bottom-right exact", x: 1280, y: 800, dx: -230, dy: 0, action: "focus-column-right" },
            { tag: "bottom-right nearer side", x: 1260, y: 770, dx: -230, dy: 0, owner: "center" },
            { tag: "bottom-right nearer bottom", x: 1250, y: 780, dx: -230, dy: 0, action: "focus-column-right" },
            { tag: "bottom-left exact", x: 0, y: 800, dx: 120, dy: 0, action: "focus-column-left" },
            { tag: "lower-left native", native: true, x: 4, y: 765, dx: 120, dy: -5, action: "focus-column-left" },
            { tag: "lower-left at 50px", x: 4, y: 760, dx: 120, dy: 0, action: "focus-column-left" },
            { tag: "outside bottom band", x: 4, y: 759, dx: 120, dy: 0, nowhere: true },
            { tag: "lower-left initial drift", x: 4, y: 765, via: [9, 765], dx: 3, dy: -90, action: "focus-window-or-workspace-down" },
            { tag: "upper-left exact", x: 0, y: 0, dx: 0, dy: 100, owner: "bar" }
        ]
    }
    function test_corner_routes(d) {
        connect(!d.native && !d.desktop)
        const x = d.x + d.dx, y = d.y + d.dy
        let f
        if (d.native) {
            f = finger(0, d.x, d.y).to(x, y, 5)
        } else {
            compare(at(d.x, d.y), "")
            feed(event("down", d.x, d.y, 100))
            if (d.via) feed(event("move", d.via[0], d.via[1], 120))
            feed(event("move", x, y, 230))
        }
        if (d.action) compare(nav().nav.progress, 1)
        else compare(nav().visible, !!d.nowhere)
        if (d.owner === "center") {
            compare(shell.surfaces.wanted, "center")
            const slide = host("edge:right").surface
            tryCompare(slide, "holder", "strip")
            tryVerify(() => Math.abs(slide.pull.at * slide.travel - (1280 - x)) < 0.1)
        }
        if (d.native) f.up()
        else feed(event("up", x, y, 320))
        compare(commands, d.action ? [d.action] : [])
        compare(shell.barVisible, d.owner === "bar")
        compare(shell.surfaces.wanted, d.owner && d.owner !== "bar" ? d.owner : "none")
    }
    function test_reverse_corner_data() {
        const cases = []
        for (const steps of [1, 16]) for (const x of [40, 1240]) for (const y of [40, 760]) {
            const dx = x === 40 ? 10 : -10
            cases.push({ tag: x + "," + y + " in " + steps, x, y, steps, dx, dy: y === 40 ? -39 : 39 })
        }
        return cases
    }
    function test_reverse_corner(d) {
        connect()
        feed(event("down", d.x, d.y, 100))
        for (let i = 1; i <= d.steps; i++)
            feed(event("move", d.x + d.dx * i / d.steps, d.y + d.dy * i / d.steps, 100 + i * 10))
        compare(nav().nav.progress, 1)
        compare(commands, [])
        feed(event("up", d.x + d.dx, d.y + d.dy, 400))
        compare(commands, [d.dy < 0 ? "focus-window-or-workspace-down" : "focus-window-or-workspace-up"])
        compare(shell.surfaces.wanted, "none")
        verify(!shell.barVisible)
    }
    function test_reverse_columns_data() {
        const cases = []
        for (const steps of [1, 16]) for (const x of [39, 1241])
            cases.push({ tag: x + " in " + steps, x, steps, dx: x === 39 ? -39 : 39 })
        return cases
    }
    function test_reverse_columns(d) {
        connect()
        feed(event("down", d.x, 760, 100))
        for (let i = 1; i <= d.steps; i++)
            feed(event("move", d.x + d.dx * i / d.steps, 760 - 10 * i / d.steps, 100 + i * 10))
        compare(nav().nav.progress, 1)
        compare(commands, [])
        feed(event("up", d.x + d.dx, 750, 400))
        compare(commands, [d.dx < 0 ? "focus-column-right" : "focus-column-left"])
        compare(shell.surfaces.wanted, "none")
    }
    function test_fractional_output() {
        connect()
        const size = { width: 1279.5, height: 799.5 }
        const sample = (phase, x, y, t) => event(phase, x, y, t, 1, size)
        feed(sample("down", 4, 759.5, 100) + sample("move", 104, 759.5, 160) + sample("up", 104, 759.5, 230))
        compare(commands, ["focus-column-left"])
    }
    function test_interior() {
        connect()
        let seq = 0
        for (const x of [40.01, 640, 1239.99]) for (const y of [40.01, 400, 759.99]) {
            feed(event("down", x, y, 100, ++seq))
            compare(stream.contact, null)
            feed(event("move", x - 200, y + 100, 170, seq) + event("up", x - 200, y + 100, 210, seq))
        }
        compare(commands, [])
        compare(shell.surfaces.wanted, "none")
        verify(!shell.barVisible)
    }
    function test_outside_click_data() {
        return [
            { tag: "bottom", window: "edge:bottom", x: 640, y: 4 },
            { tag: "left", window: "edge:left", x: 3, y: 300 },
            { tag: "corner", window: "edge:topLeft", x: 1, y: 6 },
            { tag: "bar", window: "bar", x: 500, y: 16 },
            { tag: "bar end", window: "bar", x: 2, y: 20 }
        ]
    }
    function test_outside_click(d) {
        connect(false)
        if (d.window === "bar") { ipc("bar", "show"); rest() }
        open("center")
        const item = host(d.window).contentItem
        feed(event("down", 22, 400, 100))
        block("blocked")
        mouseClick(item, d.x, d.y)
        compare(shell.surfaces.wanted, "center")
        block("clear")
        mouseClick(item, d.x, d.y)
        compare(shell.surfaces.wanted, "none")
        compare(commands, [])
    }
    function test_mouse() {
        connect(false)
        for (const [zone, x, y, dx, dy] of [
            ["topLeft", 1, 5, 0, 100], ["topRight", 319, 5, -230, 0],
            ["top", 300, 4, 0, 230], ["right", 4, 400, -230, 0],
            ["bottom", 1279, 2, -230, 0], ["left", 2, 400, 0, 100]
        ]) {
            const item = host("edge:" + zone).contentItem
            mousePress(item, x, y)
            mouseMove(item, x + dx, y + dy, 16)
            mouseRelease(item, x + dx, y + dy)
        }
        compare(commands, [])
        compare(shell.surfaces.wanted, "none")
        verify(!shell.barVisible)
    }
    function test_shared_starts_data() {
        const cases = []
        for (const steps of [1, 16]) for (const native of [true, false]) {
            for (const [name, x, y, dx, dy, action, owner] of [
                ["north west down", 1, 6, 2, 100, "focus-window-or-workspace-up"],
                ["north east down", 1279, 6, -2, 100, "focus-window-or-workspace-up"],
                ["south west up", 1, 794, 2, -100, "focus-window-or-workspace-down"],
                ["south east up", 1279, 794, -2, -100, "focus-window-or-workspace-down"],
                ["south east left", 1279, 794, -230, -2, null, "center"],
                ["south west right", 1, 794, 100, -2, "focus-column-left"],
                ["south east column", 1274, 799, -230, -2, "focus-column-right"],
                ["south east overview", 1274, 799, 0, -100, "toggle-overview"],
                ["south west overview", 6, 799, 0, -100, "toggle-overview"],
                ["north east controls", 1274, 1, -2, 230, null, "controls"],
                ["north west bar", 6, 1, 2, 90, null, "bar"]
            ]) cases.push({ tag: name + (native ? " native " : " stream ") + steps, native, steps, x, y, dx, dy, action, owner })
        }
        return cases
    }
    function test_shared_starts(d) {
        connect(!d.native)
        const f = d.native ? finger(0, d.x, d.y) : null
        const x = d.x + d.dx, y = d.y + d.dy
        if (d.native) f.to(x, y, d.steps)
        else {
            feed(event("down", d.x, d.y, 100))
            for (let i = 1; i <= d.steps; i++)
                feed(event("move", d.x + d.dx * i / d.steps, d.y + d.dy * i / d.steps, 100 + i * 10))
        }
        compare(commands, [])
        if (d.action && d.native) tryVerify(() => nav().visible)
        else compare(nav().visible, !!d.action)
        if (d.native) f.up()
        else feed(event("up", x, y, 400))
        compare(commands, d.action ? [d.action] : [])
        compare(shell.barVisible, d.owner === "bar")
        compare(shell.surfaces.wanted, d.owner && d.owner !== "bar" ? d.owner : "none")
        compare(nav().nav.swipe.fingers, 0)
    }
    function test_bar_up_closes() {
        connect(false)
        ipc("bar", "show")
        rest()
        finger(0, 2, 28).to(2, 2).up()
        verify(!shell.barVisible)
        compare(commands, [])
    }
    function test_bar_ends_data() {
        return [
            { tag: "left", x: 2, y: 20, dx: 0, dy: 120, action: "focus-window-or-workspace-up" },
            { tag: "right", x: 1278, y: 20, dx: 0, dy: 120, action: "focus-window-or-workspace-up" },
            { tag: "inward", x: 1278, y: 20, dx: -225, dy: 0, owner: "center" },
            { tag: "inward at top", x: 1278, y: 1, dx: -225, dy: 0, owner: "center" },
            { tag: "down at top", x: 1278, y: 1, dx: 0, dy: 225, owner: "controls" },
            { tag: "launcher button", x: 22, y: 18, dx: 0, dy: 0, owner: "launcher" },
            { tag: "clock", x: 1250, y: 18, dx: 0, dy: 0, owner: "controls" }
        ]
    }
    function test_bar_ends(d) {
        connect(false)
        ipc("bar", "show")
        rest()
        compare(at(d.x, d.y), "bar")
        const f = finger(0, d.x, d.y)
        if (d.dx || d.dy) f.to(d.x + d.dx, d.y + d.dy)
        compare(commands, [])
        f.up()
        compare(commands, d.action ? [d.action] : [])
        compare(shell.surfaces.wanted, d.owner ?? "none")
        compare(nav().nav.swipe.fingers, 0)
    }
    function test_bottom_right_drift_data() {
        const jitter = [[1244, 789], [1236, 793]]
        return [
            { tag: "coalesced", moves: jitter.concat([[1150, 791], [1020, 789]]) },
            { tag: "dense", moves: [[1249, 784], [1247, 788], [1243, 791], [1236, 793], [1200, 792], [1100, 790], [1020, 789]] },
            { tag: "straight", moves: [[1236, 780], [1020, 780]] },
            { tag: "unresolved", moves: jitter, short: true }
        ]
    }
    function test_bottom_right_drift(d) {
        connect()
        let t = 100
        feed(event("down", 1250, 780, t))
        for (const [x, y] of d.moves) feed(event("move", x, y, t += 30))
        compare(nav().nav.zone, "bottom")
        verify(!nav().nav.inward)
        compare(commands, [])
        const [x, y] = d.moves[d.moves.length - 1]
        feed(event("up", x, y, t + 30))
        compare(commands, d.short ? [] : ["focus-column-right"])
        compare(shell.surfaces.wanted, "none")
    }

    QtObject {
        id: other
        property string name: "HDMI-A-1"
        property real width: 1280
        property real height: 800
        property int orientation: 0
        property real devicePixelRatio: 1
    }
    function test_primary_change_data() {
        return [
            { tag: "top corner", x: 1, y: 6 },
            { tag: "bar end", x: 2, y: 20, bar: true },
            { tag: "side", x: 1, y: 300 }
        ]
    }
    function test_primary_change(d) {
        connect(false)
        if (d.bar) { ipc("bar", "show"); rest() }
        const original = Quickshell.screens
        try {
            const f = finger(0, d.x, d.y).to(d.x, d.y + 30)
            compare(nav().nav.swipe.fingers, 1)
            Quickshell.screens = [original[0], other]
            registry.displaysPrimary = other.name
            tryCompare(shell, "popupScreen", other.name)
            f.to(d.x, d.y + 60).up()
            compare(nav().nav.swipe.fingers, 0)
            compare(commands, [])
            registry.displaysPrimary = original[0].name
            tryCompare(shell, "popupScreen", original[0].name)
            finger(1, 3, 400).to(3, 520).up()
            compare(commands, ["focus-window-or-workspace-up"])
        } finally {
            Quickshell.screens = original
        }
    }
    function test_corner_recovery_data() {
        const vertical = [[16, 765], [18, 705], [18, 655]]
        const across = [[16, 756], [60, 754], [124, 752]]
        return [
            { tag: "native workspace after drift", native: true, moves: vertical, action: "focus-window-or-workspace-down" },
            { tag: "native column after diagonal", native: true, moves: across, action: "focus-column-left" },
            { tag: "workspace after drift", moves: vertical, action: "focus-window-or-workspace-down" },
            { tag: "column after diagonal", moves: across, action: "focus-column-left" },
            { tag: "short after diagonal", moves: [[16, 756], [46, 754]] },
            { tag: "unresolved diagonal", moves: [[16, 756], [48, 724]] },
            { tag: "earned column then turn", moves: [[64, 765], [64, 695]], action: "toggle-overview" },
            { tag: "actual bottom", bottom: true, moves: [[16, 796], [18, 736], [18, 686]], action: "toggle-overview" }
        ]
    }
    function test_corner_recovery(d) {
        connect(!d.native)
        const y = d.bottom ? 796 : 765
        if (d.native) {
            const f = finger(0, 4, y)
            for (const [x, to] of d.moves) {
                f.to(x, to, 1)
                // Force separate Qt samples, not one coalesced diagonal.
                tryVerify(() => Math.abs(nav().nav.pivot.x - x) < 1 && Math.abs(nav().nav.pivot.y - to) < 1)
            }
            compare(nav().landedZone, "left")
            f.up()
        } else {
            let t = 100
            feed(event("down", 4, y, t))
            for (const [x, to] of d.moves) feed(event("move", x, to, t += 50))
            compare(nav().landedZone, d.bottom ? "bottom" : "left")
            const last = d.moves[d.moves.length - 1]
            feed(event("up", last[0], last[1], t + 50))
        }
        compare(commands, d.action ? [d.action] : [])
    }
    function test_corner_retained() {
        connect(false)
        const f = finger(0, 1276, 4).to(1030, 4)
        const strip = host("edge:topRight")
        compare(shell.surfaces.wanted, "center")
        shell.niriState.fullscreen = true
        verify(strip.visible)
        compare(strip.claims.length, 0)
        f.up()
        verify(!strip.visible)
        verify(!nav().visible)
        compare(shell.surfaces.wanted, "center")
    }
    function test_corner_cancel() {
        connect()
        feed(event("down", 1260, 4, 100) + event("move", 1000, 4, 180))
        compare(shell.surfaces.wanted, "center")
        block("blocked")
        compare(shell.surfaces.wanted, "none")
        block("clear")
        feed(event("down", 1260, 4, 300, 2) + event("move", 1260, 230, 380, 2) + event("up", 1260, 230, 520, 2))
        compare(shell.surfaces.wanted, "controls")
        compare(commands, [])
    }

    function test_panels_data() {
        return [
            { tag: "bar", zone: "topLeft", x: 4, y: 1, dx: 0, dy: 90, owner: "bar" },
            { tag: "launcher", zone: "top", x: 505, y: 22, dx: 1, dy: 215, owner: "launcher" },
            { tag: "controls", zone: "topRight", x: 960, y: 7, dx: 0, dy: 240, owner: "controls" },
            { tag: "corner", zone: "topRight", x: 1277, y: 3, dx: 0, dy: 240, owner: "controls" },
            { tag: "notifications", zone: "right", x: 1276, y: 440, dx: -238, dy: 0, owner: "center" },
            { tag: "past the strip", zone: "right", x: 1240, y: 440, dx: -210, dy: 0, owner: "center", desktop: true }
        ]
    }
    function test_panels(d) {
        connect(!d.desktop)
        const strip = host("edge:" + d.zone)
        const x = d.x + d.dx, y = d.y + d.dy
        compare(at(d.x, d.y), "")
        feed(event("down", d.x, d.y, 100) + event("move", x, y, 350))
        verify(strip.pulling && strip.observed)
        verify(!nav().visible)
        tryCompare(strip.surface, "holder", "strip")
        if (d.owner === "center") fuzzyCompare(strip.surface.pull.at * strip.surface.travel, 1280 - x, 0.1)
        if (d.owner === "launcher") tryCompare(host("launcher"), "dropX", x)
        if (!d.desktop) verify(!strip.visible)
        feed(event("up", x, y, 500))
        verify(!strip.pulling && !strip.observed)
        if (d.owner === "bar") verify(shell.barVisible)
        else compare(shell.surfaces.wanted, d.owner)
        compare(commands, [])
    }

    function test_swipe_data() {
        return [
            { tag: "left", x: 22, y: 300, dx: 0, dy: -40, action: "focus-window-or-workspace-down" },
            { tag: "right", x: 1276, y: 300, dx: 0, dy: 100, action: "focus-window-or-workspace-up" },
            { tag: "bottom", x: 600, y: 770, dx: 0, dy: -70, action: "toggle-overview" },
            { tag: "bottom right", x: 1275, y: 795, dx: -150, dy: 0, action: "focus-column-right" },
            { tag: "bottom left", x: 1, y: 795, dx: 150, dy: 0, action: "focus-column-left" }
        ]
    }
    function test_swipe(d) {
        connect()
        const x = d.x + d.dx, y = d.y + d.dy
        const batch = event("down", d.x, d.y, 100) + event("move", x, y, 170)
        feed(batch.slice(0, -6))
        feed(batch.slice(-6))
        compare(nav().nav.progress, 1)
        verify(nav().visible)
        compare(commands, [])
        const up = event("up", x, y, 200)
        feed(up + up + batch + up)
        compare(commands, [d.action])
        compare(shell.surfaces.wanted, "none")
    }

    function pulls() {
        return Logic.takeEventLines(Logic.noIdentity).map(l => JSON.parse(l)).filter(e => e.operation === "edge.pull")
            .map(e => [e.outcome, e.context.trigger, e.context.reasonCode ?? ""].join(" "))
    }
    function test_refused() {
        connect()
        pulls()
        const refuse = reason => feed(JSON.stringify({ phase: "refused", reason }) + "\n")
        refuse("pointer_grab")
        refuse("pointer_grab")
        refuse("second_finger")
        verify(shell.edgeStreamReady)
        compare(pulls(), ["skipped stream pointer_grab", "skipped stream second_finger"])
        feed(event("down", 1276, 300, 100) + event("move", 1000, 300, 300) + event("up", 1000, 300, 400))
        compare(shell.surfaces.wanted, "center")
        compare(pulls(), ["succeeded stream "])
        refuse("second_finger")
        compare(pulls(), ["skipped stream second_finger"])
        stream.refusedAt -= 60000
        refuse("second_finger")
        refuse("second_finger")
        compare(pulls(), ["skipped stream second_finger"])
    }
    // however long a finger rests on the shell, a tap from niri doesn't close what it opened.
    function test_long_hold() {
        connect(false)
        const f = finger(0, 640, 3).to(640, 65)
        const strip = host("edge:top"), slide = host("launcher").slide
        tryCompare(slide, "holder", "strip")
        feed(event("down", 640, 20, 10200) + event("up", 640, 20, 10260))
        compare(slide.holder, "strip")
        verify(strip.pulling)
        f.to(668, 140).up()
        compare(shell.surfaces.wanted, "launcher")
    }
    // the all-clear of a hand never came, but niri has moved on.
    function test_lost_clear() {
        connect()
        feed(event("down", 20, 300, 100))
        block("blocked")
        verify(stream.conflict)
        feed(event("down", 1276, 300, 200, 2) + event("move", 1000, 300, 400, 2) + event("up", 1000, 300, 500, 2))
        verify(!stream.conflict)
        compare(shell.surfaces.wanted, "center")
    }

    function test_waiting_for_capture() {
        connect()
        Quickshell.captures = false
        feed(event("down", 1276, 300, 100) + event("move", 1156, 300, 145) + event("up", 1156, 300, 152))
        const slide = host("edge:right").surface
        verify(!slide.revealed && !slide.usable)
        verify(slide.pull?.thrown > 0)
        Quickshell.captures = true
        tryVerify(() => slide.usable)
    }
    function test_launcher_hold() {
        connect()
        feed(event("down", 525, 10, 100))
        const l = host("launcher")
        tryVerify(() => l.poured && l.visible && !l.slide.usable)
        compare(l.dropX, 525)
        feed(event("cancel", 525, 10, 450))
        compare(shell.surfaces.wanted, "none")
        tryVerify(() => !l.visible)
    }
    function test_native_fullscreen_data() {
        return [
            { tag: "hold", x: 640, y: 3, dx: 0, dy: 0, zone: "top" },
            { tag: "3px", x: 640, y: 3, dx: 0, dy: 3, zone: "top" },
            { tag: "launcher", x: 640, y: 3, dx: 0, dy: 55, zone: "top" },
            { tag: "right", x: 1276, y: 400, dx: 0, dy: -100, zone: "right", action: "focus-window-or-workspace-down" },
            { tag: "lower-left", x: 4, y: 765, dx: 100, dy: 0, zone: "left", action: "focus-column-left" },
            { tag: "bottom", x: 640, y: 796, dx: 0, dy: -100, zone: "bottom", action: "toggle-overview" }
        ]
    }
    function test_native_fullscreen(d) {
        connect(false)
        const f = finger(0, d.x, d.y).to(d.x + d.dx, d.y + d.dy, 1)
        const strip = host("edge:" + d.zone)
        tryVerify(() => d.action ? nav().visible : strip.pulling)
        shell.niriState.fullscreen = true
        verify(strip.visible)
        compare(strip.claims.length, 0)
        compare(at(d.x, d.y), "")
        if (d.action) {
            verify(nav().visible)
            f.up()
            compare(commands, [d.action])
        } else {
            compare(host("launcher").slide.holder, "strip")
            f.to(668, 140).up()
            compare(shell.surfaces.wanted, "launcher")
        }
        verify(!strip.visible)
        compare(strip.contacts, 0)
    }
    function test_native_navigation_hold() {
        connect(false)
        const f = finger(0, 1276, 450).to(1276, 350)
        shell.niriState.fullscreen = true
        const strip = host("edge:right")
        wait(1800)
        verify(strip.visible)
        f.up()
        verify(!strip.visible)
        compare(commands, ["focus-window-or-workspace-down"])
    }
    function test_native_unmap_data() {
        return ["bare", "disconnect", "rotation", "monitor", "cancel", "legacy"].map(tag => ({tag}))
    }
    function test_native_unmap(d) {
        connect(false)
        const f = finger(0, 640, 3)
        const strip = host("edge:top")
        if (d.tag === "legacy") stream.socket.connected = false
        if (d.tag !== "bare") f.to(640, 65)
        shell.niriState.fullscreen = true
        if (d.tag === "disconnect") stream.socket.connected = false
        if (d.tag === "rotation") { Quickshell.screen.orientation = 1; Quickshell.screen.orientation = 0 }
        if (d.tag === "monitor") shell.niriState.monitorsOn = false
        if (d.tag === "cancel") strip.take()
        verify(!strip.visible)
        compare(strip.contacts, 0)
        f.up()
        compare(commands, [])
        verify(!strip.pulling)
    }
    function test_cross_fullscreen() {
        connect(false)
        feed(event("down", 20, 300, 100) + event("move", 20, 440, 150))
        shell.niriState.fullscreen = true
        feed(event("up", 20, 440, 210))
        compare(commands, ["focus-window-or-workspace-up"])
    }
    function overview(open) {
        shell.niriState.focus = Object.assign({}, shell.niriState.focus, { overview: open })
    }
    function test_overview_over_game() {
        connect()
        compare(at(640, 796), "")
        feed(event("down", 640, 796, 100) + event("move", 640, 650, 200) + event("up", 640, 650, 220))
        compare(commands, ["toggle-overview"])
        const run = nav().queue[0]
        overview(true)
        run.exited(0, 0)
        run.running = false
        compare(at(640, 796), "edge:bottom")
        for (const [x, y] of [[4, 400], [1276, 400], [640, 4], [640, 791]]) compare(at(x, y), "")
        finger(0, 640, 796).to(640, 650).up()
        compare(commands, ["toggle-overview", "toggle-overview"])
        overview(false)
        compare(at(640, 796), "")
        verify(!host("edge:bottom").visible)
    }
    function test_overview_disappears_data() {
        return ["ipc", "unknown", "event disconnect", "stream disconnect"].map(tag => ({tag}))
    }
    function test_overview_disappears(d) {
        connect()
        overview(true)
        const f = finger(0, 640, 796).to(640, 630)
        compare(nav().nav.progress, 1)
        if (d.tag === "ipc") overview(false)
        if (d.tag === "unknown") overview(null)
        if (d.tag === "event disconnect") shell.niriState.ready = false
        if (d.tag === "stream disconnect") stream.socket.connected = false
        compare(at(640, 796), "")
        compare(nav().nav.swipe.fingers, 0)
        f.up()
        compare(commands, [])
        verify(!nav().visible)
    }
    function test_overview_closed_before_dispatch() {
        connect()
        overview(true)
        finger(0, 640, 796).to(640, 630).up()
        const run = nav().queue[0]
        finger(0, 640, 796).to(640, 630).up()
        compare(nav().queue.length, 2)
        overview(false)
        run.exited(0, 0)
        run.running = false
        compare(commands, ["toggle-overview"])
        compare(nav().queue.length, 0)
    }
    function test_overview_requires_stream() {
        shell.niriState.fullscreen = true
        overview(true)
        compare(at(640, 796), "")
        Quickshell.edgeStream = "0"
        try { compare(at(640, 796), "") }
        finally { Quickshell.edgeStream = "1" }
    }
    function test_turn() {
        connect()
        feed(event("down", 1260, 300, 100) + event("move", 980, 300, 400))
        compare(shell.surfaces.wanted, "center")
        verify(!nav().visible)
        feed(event("move", 980, 450, 2200))
        verify(nav().visible)
        compare(shell.surfaces.wanted, "none")
        feed(event("up", 980, 450, 2250))
        compare(commands, ["focus-window-or-workspace-up"])
    }
    function test_turn_back() {
        connect()
        feed(event("down", 1260, 300, 100) + event("move", 1260, 400, 180))
        verify(nav().visible)
        feed(event("move", 1060, 400, 350))
        tryCompare(nav(), "visible", false, 250)
        const slide = host("edge:right").surface
        fuzzyCompare(slide.pull.at * slide.travel, 200, 0.1)
        feed(event("up", 1060, 400, 550))
        compare(shell.surfaces.wanted, "center")
        compare(commands, [])
    }
    function test_held_release() {
        connect()
        feed(event("down", 1276, 300, 100) + event("move", 1175, 300, 140) + event("up", 1175, 300, 300))
        compare(shell.surfaces.wanted, "none")
        feed(event("down", 20, 300, 400, 2) + event("move", 20, 420, 500, 2) + event("up", 20, 420, 2100, 2))
        compare(commands, ["focus-window-or-workspace-up"])
    }

    function test_abort_data() {
        return ["cancel", "socket", "orientation", "power", "mismatch", "seq", "second", "backwards", "malformed"].map(tag => ({tag}))
    }
    function test_abort(d) {
        connect()
        feed(event("down", 1276, 300, 100) + event("move", 1050, 300, 200))
        compare(shell.surfaces.wanted, "center")
        if (d.tag === "cancel") feed(event("cancel", 1050, 300, 250))
        if (d.tag === "socket") stream.socket.connected = false
        if (d.tag === "orientation") { Quickshell.screen.orientation = 1; Quickshell.screen.orientation = 0 }
        if (d.tag === "power") shell.niriState.monitorsOn = false
        if (d.tag === "mismatch") feed(event("move", 1050, 300, 220, 1, {width: 800, height: 1280}))
        if (d.tag === "seq") feed(event("up", 1050, 300, 220, 2))
        if (d.tag === "second") feed(event("down", 4, 300, 220, 2))
        if (d.tag === "backwards") feed(event("move", 1050, 300, 120))
        if (d.tag === "malformed") feed("not JSON\n")
        compare(shell.surfaces.wanted, "none")
        compare(nav().nav.swipe.fingers, 0)
        feed(event("move", 1050, 500, 350) + event("up", 1050, 500, 380))
        compare(commands, [])
    }
    function block(phase, seq = 1) { feed(JSON.stringify({phase, seq}) + "\n") }
    function test_blocked_data() {
        return ["wire first", "native first", "late down", "clear first", "eof"].map(tag => ({tag}))
    }
    function test_blocked(d) {
        connect(false)
        const observed = event("down", 20, 300, 100) + event("move", 20, 450, 180)
        if (d.tag !== "late down") feed(observed)
        const nativeFirst = d.tag === "native first" || d.tag === "late down"
        let f = nativeFirst ? finger(0, 4, 300) : null
        if (d.tag === "late down") {
            f.to(4, 450)
            feed(observed)
        }
        block("blocked")
        verify(stream.conflict)
        compare(stream.contact, null)
        block("clear", 0)
        verify(stream.conflict)
        if (!f) f = finger(0, 4, 300)
        if (d.tag === "eof") stream.socket.connected = false
        if (d.tag === "clear first") block("clear")
        verify(stream.conflict)
        f.to(4, 540).up()
        if (d.tag !== "eof" && d.tag !== "clear first") {
            verify(stream.conflict)
            finger(1, 1276, 300).to(990, 300).up()
            block("clear")
        }
        verify(!stream.conflict)
        feed(event("up", 20, 450, 210))
        compare(commands, [])
        compare(shell.surfaces.wanted, "none")
        finger(0, 4, 300).to(4, 450).up()
        compare(commands, ["focus-window-or-workspace-up"])
    }
    function test_stale_clear_and_disconnect() {
        connect()
        feed(event("down", 20, 300, 100))
        block("blocked")
        block("clear")
        feed(event("down", 20, 300, 200, 2))
        block("blocked", 2)
        block("clear")
        verify(stream.conflict)
        stream.socket.connected = false
        verify(!stream.conflict)
        tryVerify(() => stream.socket.connected)
        feed('{"Ok":"Handled"}\n')
        feed(event("move", 20, 450, 240, 2) + event("up", 20, 450, 250, 2))
        compare(commands, [])
    }
    // a pull as niri streams it. a finger never told to lift is one whose lift was lost.
    function sent(phase, x, y, timeMs, seq) { feed(event(phase, x, y, timeMs, seq)) }
    function wanted() { return shell.surfaces.wanted }
    function takesIn(w) { return w.mask.item.width > 0 && w.mask.item.height > 0 }
    function streamed(seq) {
        sent("down", 640, 4, seq * 1000, seq)
        sent("move", 640, 60, seq * 1000 + 30, seq)
        sent("move", 640, 180, seq * 1000 + 90, seq)
        sent("up", 640, 180, seq * 1000 + 100, seq)
        rest()
        return wanted()
    }
    function test_dragged_out_it_takes_nothing_data() {
        const out = []
        for (const which of ["controls", "center"]) for (const then of ["a pull", "its own pull", "screens off", "ipc close", "ipc toggle", "ipc open", "back"]) out.push({ tag: which + ", " + then, which: which, then: then })
        return out
    }
    function test_dragged_out_it_takes_nothing(d) {
        connect(false)
        const cc = d.which === "controls", name = cc ? "control-center" : "notifications"
        open(d.which)
        const w = cc ? panel() : host("notification-center"), s = w.slide
        const f = cc ? finger(1, 1070, 780).to(1070, 680) : finger(1, 1281 - s.travel, 780).to(1100, 780)
        wait(300)
        verify(takesIn(w) && s.holder === "drag")
        // all but the shadow, or the gap before the cards.
        const left = cc ? s.lead - 1 : 12, out = (1 - s.position) * s.travel
        if (cc) f.to(1070, 680 - (s.travel - left - out), 20)
        else f.to(1100 + s.travel - left - out, 780, 20)
        tryVerify(() => Math.abs(s.position * s.travel - left) < 1, 1000, "where the finger has it")
        verify(!takesIn(w) && w.visible, "nothing of it to see, nothing it takes")
        compare(w.wlr_keyboardFocus, WlrKeyboardFocus.None)
        compare(at(500, 500), "")
        if (d.then === "back") {
            // it was there all along: it goes on with it.
            if (cc) f.to(1070, 680); else f.to(1100, 780)
            verify(takesIn(w))
            f.up()
            rest()
            compare(wanted(), d.which)
            compare(s.position, 1)
            return
        }
        verify(!stream.busy)
        if (d.then === "a pull") compare(streamed(1), "launcher")
        else if (d.then === "its own pull") {
            const [x, y, tx, ty] = cc ? [1100, 4, 1100, 500] : [1276, 400, 800, 400]
            sent("down", x, y, 1000)
            sent("move", (x + tx) / 2, (y + ty) / 2, 1060)
            sent("move", tx, ty, 1120)
            sent("up", tx, ty, 1400)
            rest()
            compare(wanted(), d.which)
            verify(takesIn(w) && s.position === 1)
        } else if (d.then === "ipc open") {
            ipc(name, "open")
            rest()
            compare(wanted(), d.which)
            verify(takesIn(w) && s.position === 1 && s.swipe.fingers === 0)
            // qt still has the lost one down, and its id is the next finger's: that one
            // only ends it. the one after drags.
            const drag = () => { (cc ? finger(1, 1070, 780).to(1070, 380, 30) : finger(1, 1281 - s.travel, 780).to(1270, 780, 30)).up(); rest() }
            drag()
            if (wanted() !== "none") drag()
            compare(wanted(), "none")
        } else {
            if (d.then === "screens off") {
                shell.niriState.monitorsOn = false
                tryVerify(() => !stream.socket.connected)
                shell.niriState.monitorsOn = true
                feed('{"Ok":"Handled"}\n')
            }
            else if (d.then === "ipc close") ipc(name, "close")
            else ipc(name, cc ? "toggleControlCenter" : "toggleCenter")
            rest()
            compare(wanted(), "none")
            compare(streamed(1), "launcher")
        }
        verify(!stream.busy)
    }
    // a pull whose lift was lost, and every ending by name: no finger counts any more,
    // and the next pull is an ordinary one. one that was there after all is nobody's.
    function test_named_nobody_has_it_data() {
        const out = []
        for (const on of ["strip", "bar"]) for (const by of ["launcher open", "launcher search", "launcher close", "launcher toggle", "control-center open", "screens off", "rotation"]) out.push({ tag: on + ", " + by, on: on, by: by })
        return out
    }
    function test_named_nobody_has_it(d) {
        connect(false)
        if (d.on === "bar") {
            ipc("bar", "show")
            rest()
        }
        const w = host(d.on === "bar" ? "bar" : "edge:top"), f = finger(0, 640, 4).to(640, 170)
        const [target, call] = d.by.split(" ")
        if (d.by === "screens off") {
                shell.niriState.monitorsOn = false
                tryVerify(() => !stream.socket.connected)
                shell.niriState.monitorsOn = true
                feed('{"Ok":"Handled"}\n')
            }
        else if (d.by === "rotation") { Quickshell.screen.orientation = 1; Quickshell.screen.orientation = 0 }
        else if (call === "search") ipc(target, call, "x")
        else ipc(target, call)
        compare(w.contacts, 0)
        verify(!w.following && !stream.busy)
        const then = wanted()
        f.to(640, 300).up()
        rest()
        compare(wanted(), then)
        compare(w.contacts, 0)
        ipc("launcher", "close")
        ipc("control-center", "close")
        rest()
        compare(streamed(1), "launcher")
    }
    // a close that closes nothing ends nobody's pull.
    function test_closing_nothing_data() { return ["bar", "launcher", "pressed", "streamed", "bottom"].map(tag => ({ tag: tag })) }
    function test_closing_nothing(d) {
        connect(false)
        const all = (but) => { for (const t of ["notifications", "control-center", "launcher", "bar"]) if (t !== but) ipc(t, t === "bar" ? "hide" : "close") }
        if (d.tag === "streamed") {
            sent("down", 640, 15, 1000)
            all()
            sent("move", 640, 60, 1100)
            all("launcher")
            sent("move", 640, 180, 1200)
            sent("up", 640, 180, 1300)
            rest()
            compare(wanted(), "launcher")
            return
        }
        const f = d.tag === "bottom" ? finger(0, 640, 797) : finger(0, d.tag === "bar" ? 160 : 640, 4)
        if (d.tag === "pressed") all()
        if (d.tag === "bottom") f.to(640, 750)
        else f.to(f.x, 70)
        const w = host(d.tag === "bar" ? "edge:topLeft" : d.tag === "bottom" ? "edge:bottom" : "edge:top")
        compare(w.contacts, 1)
        all(d.tag === "pressed" ? "launcher" : d.tag)
        compare(w.contacts, 1)
        f.to(f.x, d.tag === "bottom" ? 600 : 180)
        f.up()
        rest()
        if (d.tag === "bottom") verify(commands.length > 0)
        else if (d.tag === "bar") verify(shell.barVisible)
        else compare(wanted(), "launcher")
    }
    // right where the last of it goes off screen, a finger that trembles changes nothing,
    // nor does one that lets go beyond it: the keyboard goes once.
    function test_trembling_data() {
        const out = []
        for (const which of ["controls", "center"]) for (const then of ["back", "let go"]) out.push({ tag: which + ", " + then, which: which, then: then })
        return out
    }
    function test_trembling(d) {
        connect(false)
        const cc = d.which === "controls"
        open(d.which)
        const w = cc ? panel() : host("notification-center"), s = w.slide, asked = []
        const note = () => asked.push(w.wlr_keyboardFocus)
        w.wlr_keyboardFocusChanged.connect(note)
        const f = cc ? finger(1, 1070, 780).to(1070, 680) : finger(1, 1281 - s.travel, 780).to(1100, 780)
        wait(200)
        // px of it on screen.
        const show = (px, steps) => { const by = px - (s.travel - s.blank - s.offset); if (cc) f.to(1070, f.y + by, steps); else f.to(f.x - by, 780, steps); wait(60) }
        show(1, 20)
        for (let i = 0; i < 4; i++) { show(-1, 1); show(1, 1) }
        compare(asked, [WlrKeyboardFocus.None])
        verify(s.hidden && !takesIn(w))
        if (d.then === "back") {
            show(20, 4)
            compare(asked.length, 2)
            verify(takesIn(w))
            show(1, 4)
            compare(asked.length, 2)
            if (cc) f.to(1070, 680); else f.to(1100, 780)
        }
        else show(-5, 1)
        f.up()
        rest()
        compare(asked.length, d.then === "back" ? 2 : 1)
        compare(wanted(), d.then === "back" ? d.which : "none")
        verify(!s.hidden)
    }
    // closed without a name: what was lost on the edge that opened it goes with it.
    function test_closed_nobody_has_it_data() { return [{ tag: "strip" }, { tag: "bar" }] }
    function test_closed_nobody_has_it(d) {
        connect(false)
        if (d.tag === "bar") {
            ipc("bar", "show")
            rest()
        }
        const w = host(d.tag === "bar" ? "bar" : "edge:top")
        finger(0, 640, 4).to(640, 170)
        compare(w.contacts, 1)
        shell.closeLauncher("dismiss")
        rest()
        compare(wanted(), "none")
        compare(w.contacts, 0)
        verify(!stream.busy)
        compare(streamed(1), "launcher")
    }
    function test_native_second() {
        connect(false)
        feed(event("down", 20, 300, 100) + event("move", 20, 450, 190))
        const f = finger(0, 1276, 400)
        compare(stream.contact, null)
        f.to(1040, 400).up()
        feed(event("up", 20, 450, 270))
        compare(commands, [])
        compare(shell.surfaces.wanted, "none")
        const native = finger(0, 4, 300)
        feed(event("down", 20, 300, 300, 2))
        native.up()
        feed(event("move", 20, 500, 450, 2) + event("up", 20, 500, 500, 2))
        compare(commands, [])
        finger(0, 4, 300).to(4, 450).up()
        compare(commands, ["focus-window-or-workspace-up"])
    }
    function test_dropped_queue() {
        connect()
        for (let seq = 1; seq <= 16; seq++)
            feed(event("down", 20, 300, 100, seq) + event("move", 20, 450, 190, seq) + event("up", 20, 450, 250, seq))
        compare(commands.length, 1)
        compare(nav().queue.length, 8)
        const run = nav().queue[0]
        stream.socket.connected = false
        verify(!shell.edgeStreamReady)
        run.exited(1, 0)
        run.running = false
        compare(commands.length, 1)
        compare(nav().queue.length, 0)
    }
}
