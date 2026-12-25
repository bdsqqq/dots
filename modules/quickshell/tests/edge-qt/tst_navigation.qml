import QtQuick
import QtTest
import Quickshell
import "primitives/FrameLogic.js" as Logic

ShellCase {
    id: test
    name: "navigation"

    property var commands: []
    function initTestCase() {
        Quickshell.navigation = "1"
        Quickshell.run = process => {
            if (process.command?.[0] === "niri") test.commands = test.commands.concat([process.command])
        }
    }
    function feedback() { return host("edge-feedback") }
    function bead() { return find(feedback().contentItem, i => "pop" in i && "phase" in i) }
    function finish(process, code, status) {
        if (code !== undefined) process.exited(code, status ?? 0)
        process.running = false
    }

    function report(change) {
        shell.niriState.focus = Object.assign({}, shell.niriState.focus, change)
    }
    function test_activation_required() {
        commands = []
        Quickshell.navigation = "0"
        try {
            for (const hosts of shell.data) for (const w of hosts.instances ?? []) {
                verify(w.zone !== "left" && w.zone !== "bottom")
                verify(w.wlr_namespace !== "quickshell-edge-feedback")
            }
            const right = host("edge:right")
            compare(right.navigation, null)
            const t = touchEvent(right.contentItem)
            t.press(0, right.contentItem, 4, 400).commit()
            t.move(0, right.contentItem, 4, 300).commit()
            t.release(0, right.contentItem, 4, 300).commit()
            const top = host("edge:top").contentItem
            const pull = touchEvent(top)
            pull.press(1, top, 300, 4).commit()
            wait(16)
            pull.move(1, top, 300, 300).commit()
            tryVerify(() => shell.surfaces.wanted === "launcher")
            pull.release(1, top, 300, 300).commit()
            compare(commands.length, 0)
        } finally {
            Quickshell.navigation = "1"
        }
    }
    function test_claims() {
        compare(at(1, 1), "edge:topLeft")
        compare(at(1278, 1), "edge:topRight")
        compare(at(1, 798), "edge:bottom")
        compare(at(1278, 798), "edge:bottom")
        compare(at(7, 400), "edge:left")
        compare(at(8, 400), "")
        compare(at(400, 791), "")
        compare(at(400, 792), "edge:bottom")
        open("controls")
        compare(under(4, 400).map(h => h.name), ["edge:left"])
        compare(under(1100, 796).map(h => h.name), ["edge:bottom"])
        tap(4, 400)
        rest()
        compare(shell.surfaces.wanted, "none")
        shell.niriState.fullscreen = true
        for (const [x, y] of [[4, 400], [1277, 400], [400, 796]]) compare(at(x, y), "")
        shell.niriState.ready = false
        shell.niriState.fullscreen = false
        compare(at(4, 400), "")
        compare(at(400, 796), "")
    }
    function test_release_data() {
        return [
            { tag: "left", x: 4, y: 440, dx: 0, dy: -100, action: "focus-window-or-workspace-down" },
            { tag: "right", x: 1276, y: 440, dx: 0, dy: 100, action: "focus-window-or-workspace-up" },
            { tag: "bottom-left", x: 640, y: 796, dx: -100, dy: 0, action: "focus-column-right" },
            { tag: "bottom-right", x: 640, y: 796, dx: 100, dy: 0, action: "focus-column-left" },
            { tag: "bottom-up", x: 640, y: 796, dx: 0, dy: -100, action: "toggle-overview" }
        ]
    }
    function test_release(d) {
        commands = []
        const w = feedback()
        verify(!w.visible)
        const f = finger(0, d.x, d.y).to(d.x + d.dx, d.y + d.dy)
        compare(w.nav.swipe.x, d.x)
        compare(w.nav.y, d.y)
        compare(w.nav.progress, 1)
        compare(bead().phase, "held")
        verify(w.visible)
        compare(commands.length, 0)
        compare(at(640, 500), "")
        compare(at(d.x, d.y), f.on)
        f.up()
        compare(commands, [["niri", "msg", "action", d.action]])
        compare(shell.surfaces.wanted, "none")
        verify(w.pending !== null && w.visible)
        compare(bead().phase, "held")
        if (d.dx) {
            report({ window: 12 })
            compare(bead().phase, "held")
            finish(w.pending, 0)
        } else {
            finish(w.pending, 0)
            compare(bead().phase, "held")
            report(d.tag === "bottom-up" ? { overview: true } : { workspace: 2, window: null })
        }
        compare(bead().phase, "popping")
        tryCompare(w, "visible", false)
    }
    function test_top_touch_wins_data() {
        const cases = []
        for (const bar of [false, true]) for (const first of [false, true]) {
            for (const [x, owner] of [[640, "launcher"], [1100, "controls"]])
                cases.push({ tag: `${bar ? "bar" : "strip"} ${owner} ${first ? "first" : "second"}`, bar, first, x, owner })
        }
        return cases
    }
    function test_top_touch_wins(d) {
        commands = []
        if (d.bar) {
            ipc("bar", "show")
            rest()
        }
        const top = () => finger(1, d.x, 4)
        const swipe = () => finger(0, 4, 440).to(4, 320)
        const a = d.first ? top() : swipe()
        const b = d.first ? swipe() : top()
        const pull = d.first ? a : b
        const nav = d.first ? b : a
        compare(feedback().nav.swipe.phase, "cancelled")
        pull.to(d.x, 300).up()
        nav.up()
        rest()
        compare(shell.surfaces.wanted, d.owner)
        compare(commands.length, 0)
        verify(!feedback().visible)
    }
    function test_cancelled_top_and_recovery() {
        commands = []
        const top = finger(1, 100, 4)
        const nav = finger(0, 4, 440).to(4, 320)
        top.to(180, 4).up()
        nav.to(4, 200).up()
        compare(commands.length, 0)
        finger(0, 4, 440).to(4, 320).up()
        compare(commands.length, 1)
        report({ workspace: 3 })
        finish(feedback().pending, 0)
        compare(bead().phase, "popping")
        tryCompare(feedback(), "visible", false)
    }
    function test_right_inward() {
        commands = []
        const f = finger(0, 1276, 440).to(990, 440)
        verify(!feedback().visible)
        compare(shell.surfaces.wanted, "center")
        f.up()
        rest()
        verify(shell.centerOpen)
        compare(commands.length, 0)
    }
    function test_right_keeps_its_first_axis() {
        commands = []
        finger(0, 1276, 440).to(1176, 440).to(1276, 200).up()
        rest()
        compare(shell.surfaces.wanted, "none")
        finger(0, 1276, 440).to(1276, 240).to(976, 440).up()
        rest()
        compare(shell.surfaces.wanted, "none")
        compare(commands.length, 0)
    }
    function test_dispatch_failure() {
        for (const [code, status] of [[1, 0], [0, 1], [undefined, undefined]]) {
            finger(0, 4, 440).to(4, 320).up()
            report({ window: shell.niriState.focus.window + 1 })
            finish(feedback().pending, code, status)
            compare(bead().phase, "retracting")
            tryCompare(feedback(), "visible", false)
        }
    }
    function test_success_belongs_to_its_own_contact() {
        commands = []
        const w = feedback()
        finger(0, 4, 440).to(4, 320).up()
        const first = w.pending
        const next = finger(1, 640, 796).to(520, 796)
        next.up()
        compare(commands.length, 1)
        report({ window: 11 })
        finish(first, 0)
        compare(bead().phase, "held")
        compare(commands.length, 2)
        const second = w.pending
        finish(second, 0)
        compare(bead().phase, "held")
        report({ window: 10 })
        compare(bead().phase, "popping")
        tryCompare(w, "visible", false)
    }
    function test_fullscreen_after_dispatch() {
        const w = feedback()
        finger(0, 4, 440).to(4, 320).up()
        shell.niriState.fullscreen = true
        compare(at(4, 440), "")
        compare(at(640, 796), "")
        compare(bead().phase, "held")
        report({ workspace: 2 })
        finish(w.pending, 0)
        compare(bead().phase, "popping")
        tryCompare(w, "visible", false)
    }
    function test_noop_then_swipe() {
        commands = []
        const w = feedback()
        finger(0, 640, 796).to(520, 796).up()
        finish(w.pending, 0)
        report({ overview: true, workspace: 2, window: 11 })
        compare(bead().phase, "held", "a different workspace isn't a column change")
        finger(0, 4, 440).to(4, 320).up()
        tryVerify(() => commands.length === 2, 1000)
        compare(bead().phase, "held")
        finish(w.pending, 0)
        compare(bead().phase, "held")
        report({ window: 12 })
        compare(bead().phase, "popping")
        tryCompare(w, "visible", false)
    }
    function test_noop_or_unknown() {
        report({ overview: null })
        finger(0, 640, 796).to(640, 650).up()
        finish(feedback().pending, 0)
        report({ overview: true, window: 12 })
        compare(bead().phase, "held")
        tryCompare(bead(), "phase", "retracting", 1000)
        tryCompare(feedback(), "visible", false)
    }
    function test_hung_process_does_not_replay_expired_swipes() {
        commands = []
        const w = feedback()
        finger(0, 4, 440).to(4, 320).up()
        finger(1, 640, 796).to(520, 796).up()
        compare(commands.length, 1)
        w.pending.releasedAt = Date.now() - Logic.navTimeoutMs
        tryCompare(w, "visible", false, Logic.navTimeoutMs + 1000)
        compare(w.queue.length, 0)
        compare(commands.length, 1)
    }
    function test_disconnect_or_rotation_drops_queue() {
        for (const rotate of [false, true]) {
            commands = []
            const w = feedback()
            finger(0, 4, 440).to(4, 320).up()
            finger(1, 640, 796).to(520, 796).up()
            compare(commands.length, 1)
            if (rotate) Quickshell.screen.width = 800
            else shell.niriState.ready = false
            compare(w.queue.length, 0)
            compare(w.pending, null)
            shell.niriState.ready = true
            Quickshell.screen.width = 1280
            tryCompare(w, "visible", false)
            compare(commands.length, 1)
        }
    }
    function test_cancelled_contacts() {
        commands = []
        const w = feedback()
        const a = finger(0, 4, 400).to(4, 300)
        const b = finger(1, 4, 500)
        compare(bead().phase, "retracting")
        b.up()
        a.to(4, 200).up()
        const c = finger(0, 640, 796).to(500, 796)
        tryCompare(w, "visible", false, Logic.navTimeoutMs + 1000)
        c.up()
        const d = finger(0, 4, 400).to(4, 300)
        shell.niriState.ready = false
        compare(w.nav.swipe.fingers, 0)
        verify(!w.visible)
        d.up()
        compare(commands.length, 0)
    }
    function test_mismatched_release() {
        commands = []
        const f = finger(0, 4, 400).to(4, 300)
        feedback().lifted(true, { device: { type: PointerDevice.TouchScreen } })
        f.up()
        compare(commands.length, 0)
        compare(bead().phase, "retracting")
        tryCompare(feedback(), "visible", false)
    }
    function test_non_touch() {
        commands = []
        const strip = host("edge:bottom").contentItem
        mousePress(strip, 640, 4)
        mouseMove(strip, 540, 4, 16)
        verify(!feedback().visible)
        mouseRelease(strip, 540, 4)
        compare(commands.length, 0)
    }
}
