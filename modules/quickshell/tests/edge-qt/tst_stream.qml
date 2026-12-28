import QtQuick
import QtTest
import Quickshell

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
        for (const [x, y, zone] of [
            [4, 4, "topLeft"], [1276, 4, "topRight"], [4, 796, "bottom"], [1276, 796, "bottom"],
            [4, 35, "left"], [1276, 35, "right"], [4, 765, "left"], [1276, 765, "right"],
            [4, 8, "left"], [1272, 8, "right"], [4, 792, "bottom"], [1276, 792, "bottom"]
        ]) {
            shell.niriState.fullscreen = false
            compare(under(x, y).map(h => h.name), ["edge:" + zone])
            shell.niriState.fullscreen = true
            compare(at(x, y), "")
            feed(event("down", x, y, 100, ++seq))
            compare(stream.contact.strip.zone, zone)
            feed(event("up", x, y, 120, seq))
        }
        for (const [x, y, zone] of [[15, 35, "topLeft"], [1260, 35, "topRight"], [15, 765, "bottom"], [1260, 765, "bottom"]]) {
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
            { tag: "bottom-right overlap", x: 1260, y: 770, dx: -230, dy: 0, action: "focus-column-right" },
            { tag: "bottom-left exact", x: 0, y: 800, dx: 120, dy: 0, action: "focus-column-left" },
            { tag: "lower-left native", native: true, x: 4, y: 765, dx: 120, dy: -5, action: "focus-column-left" },
            { tag: "lower-left at 50px", x: 4, y: 760, dx: 120, dy: 0, action: "focus-column-left" },
            { tag: "outside bottom band", x: 4, y: 759, dx: 120, dy: 0 },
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
        else verify(!nav().visible)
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
            { tag: "corner", zone: "topRight", x: 1278, y: 3, dx: 0, dy: 240, owner: "controls" },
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
    function test_native_navigation_timeout() {
        connect(false)
        const f = finger(0, 1276, 450).to(1276, 350)
        shell.niriState.fullscreen = true
        const strip = host("edge:right")
        verify(strip.visible)
        tryVerify(() => !strip.visible, 2500)
        f.up()
        compare(commands, [])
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
        const run = nav().pending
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
        const run = nav().pending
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
        verify(!nav().visible)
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
        compare(commands, [])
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
