import QtQuick
import QtTest
import Touch
import Quickshell
import "primitives/FrameLogic.js" as Logic
import "design" as Design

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
    function test_early_hint_data() {
        return [
            { tag: "left", x: 4, y: 440, dx: 1, dy: -3, hint: "workspace-down" },
            { tag: "workspace", x: 1276, y: 440, dx: -1, dy: 3, hint: "workspace-up" },
            { tag: "column", x: 640, y: 796, dx: -3, dy: -1, hint: "column-right" },
            { tag: "overview", x: 640, y: 796, dx: 1, dy: -3, hint: "overview" }
        ]
    }
    function test_early_hint(d) {
        commands = []
        const f = finger(0, d.x, d.y).to(d.x + d.dx, d.y + d.dy, 1)
        tryCompare(bead(), "phase", "held")
        compare(bead().hint, d.hint)
        verify(feedback().visible)
        compare(feedback().nav.leg, null)
        f.up()
        tryCompare(feedback(), "visible", false)
        compare(commands.length, 0)
    }
    function test_center_jitter() {
        commands = []
        const f = finger(0, 1276, 400).to(1274, 397, 1)
        wait(30)
        verify(!feedback().visible)
        f.to(1264, 394, 1).to(1076, 360, 1)
        tryVerify(() => host("edge:right").pulling && !feedback().visible)
        f.up()
        rest()
        verify(shell.centerOpen)
        compare(commands.length, 0)
    }
    function test_right_preview_keeps_icon_through_wobble() {
        const f = finger(0, 1276, 400).to(1276, 396, 1)
        tryCompare(bead(), "hint", "workspace-down")
        f.to(1273, 396, 1)
        tryVerify(() => feedback().nav.direction === null)
        compare(bead().phase, "held")
        compare(bead().hint, "workspace-down")
        f.up()
        tryCompare(feedback(), "visible", false)
    }
    function test_slanted_center_pull_data() {
        return [{ tag: "coalesced", steps: 1 }, { tag: "dense", steps: 20 }]
    }
    function test_slanted_center_pull(d) {
        commands = []
        const f = finger(0, 1276, 400).to(1268, 388, 1)
        tryCompare(bead(), "hint", "workspace-down")
        f.to(1076, 280, d.steps)
        tryVerify(() => host("edge:right").pulling && !feedback().visible)
        f.up()
        rest()
        verify(shell.centerOpen)
        compare(commands.length, 0)
    }
    function test_rezone_only_changes_a_tentative_left_corner() {
        const w = feedback()
        const f = finger(0, 4, 765)
        w.rezone("right")
        compare(w.nav.zone, "left")
        f.to(4, 753, 1)
        tryCompare(bead(), "phase", "held")
        const start = w.nav.swipe.t
        w.rezone("bottom")
        compare(w.nav.zone, "bottom")
        compare(w.landedZone, "left")
        compare(w.nav.swipe.t, start)
        compare(w.nav.swipe.fingers, 1)
        compare(w.nav.leg, null)
        compare(bead().phase, "held")
        compare(bead().hint, "")
        w.rezone("left")
        f.to(4, 735, 1)
        tryVerify(() => w.nav.along === 18, 1000, "no credit for the first 12px")
        w.rezone("bottom")
        compare(w.nav.zone, "left")
        f.up()
    }
    function test_workspace_hint_yields_to_direct_pull() {
        commands = []
        const f = finger(0, 1276, 440).to(1275, 443, 1)
        tryCompare(bead(), "hint", "workspace-up")
        f.to(1270, 443, 1)
        compare(bead().phase, "held")
        f.to(990, 455)
        verify(host("edge:right").pulling && bead().phase !== "held")
        tryCompare(feedback(), "visible", false, 250)
        f.up()
        rest()
        verify(shell.centerOpen)
        compare(commands.length, 0)
    }
    function test_diagonal_start_recovers() {
        commands = []
        const f = finger(0, 640, 796).to(624, 780, 1)
        // it shows, but not what it is for.
        tryCompare(bead(), "phase", "held")
        compare(bead().hint, "")
        f.to(584, 700)
        compare(bead().hint, "overview")
        compare(commands.length, 0)
        f.up()
        compare(commands, [["niri", "msg", "action", "toggle-overview"]])
        finish(feedback().pending, 0)
        compare(bead().phase, "held")
        report({ overview: true })
        compare(bead().phase, "popping")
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
        const hints = { right: "workspace-up", "bottom-left": "column-right", "bottom-right": "column-left", "bottom-up": "overview" }
        if (d.tag in hints) compare(bead().hint, hints[d.tag])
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
    function test_right_inward_data() {
        return [{ tag: "kept", x: 1040, opens: true }, { tag: "put back", x: 1190, opens: false }]
    }
    function test_right_inward(d) {
        commands = []
        const f = finger(0, 1276, 440)
        const strip = host("edge:right")
        verify(!feedback().visible)
        f.to(990, 440)
        verify(strip.pulling && strip.surface.pull.at > strip.surface.openFrom)
        compare(shell.surfaces.wanted, "center")
        verify(!feedback().visible)
        f.to(d.x, 440)
        wait(120)
        verify(strip.pulling && strip.surface.pull.at > 0)
        f.up()
        ipc("edge", "fallback", "right")
        rest()
        compare(shell.centerOpen, d.opens)
        verify(!feedback().visible)
        compare(commands.length, 0)
    }
    function test_short_diagonal_pull_resolves_to_workspace() {
        commands = []
        const f = finger(0, 1276, 320).to(1260, 332, 1)
        tryVerify(() => host("edge:right").pulling)
        verify(!feedback().visible)
        f.to(1236, 392, 4)
        tryCompare(bead(), "hint", "workspace-up")
        compare(shell.surfaces.wanted, "none")
        compare(commands.length, 0)
        f.up()
        compare(commands, [["niri", "msg", "action", "focus-window-or-workspace-up"]])
        finish(feedback().pending, 0)
        report({ workspace: 2 })
        rest()
    }
    function test_turn_to_workspace_data() {
        return [{ tag: "straight" }, { tag: "slanted", slanted: true }]
    }
    function test_turn_to_workspace(d) {
        commands = []
        const f = finger(0, 1276, 320).to(990, 320, 16)
        wait(1300)
        verify(!feedback().visible)
        if (d.slanted) {
            f.to(970, 360, 1)
            tryVerify(() => feedback().nav.direction === null)
            compare(feedback().nav.leg, "left")
            verify(host("edge:right").pulling && !feedback().visible)
        }
        f.to(f.x, 460)
        compare(shell.surfaces.wanted, "none")
        compare(bead().hint, "workspace-up")
        ipc("edge", "fallback", "right")
        tryCompare(host("notification-center"), "mapped", false, 1200)
        compare(bead().phase, "held")
        f.up()
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        compare(commands, [["niri", "msg", "action", "focus-window-or-workspace-up"]])
        finish(feedback().pending, 0)
        report({ workspace: 2 })
        compare(bead().phase, "popping")
        rest()
    }
    function test_turn_to_notifications_data() {
        return [{ tag: "pull", dx: 270, opens: true }, { tag: "lift hook", dx: 20, opens: false }]
    }
    function test_turn_to_notifications(d) {
        commands = []
        const strip = host("edge:right")
        const f = finger(0, 1276, 440).to(1256, 240)
        tryVerify(() => feedback().nav.pivot.x === 1256)
        compare(bead().hint, "workspace-down")
        f.to(1256 - d.dx, 240, 2)
        tryVerify(() => strip.surface.pull?.dx === -d.dx)
        verify(bead().phase !== "held")
        tryCompare(feedback(), "visible", false, 250)
        f.up()
        ipc("edge", "fallback", "right")
        rest()
        compare(shell.centerOpen, d.opens)
        compare(commands.length, 0)
    }
    function test_short_pivot_and_hold_data() {
        return [{ tag: "short", dy: 20 }, { tag: "held", dy: 100 }]
    }
    function test_short_pivot_and_hold(d) {
        commands = []
        const f = finger(0, 1276, 320).to(990, 320).to(990, 320 + d.dy, 2)
        tryCompare(bead(), "hint", "workspace-up")
        compare(shell.surfaces.wanted, "none")
        if (d.dy === 100) wait(Logic.navTimeoutMs + 300)
        compare(bead().phase, "held")
        f.up()
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        compare(commands.length, d.dy === 100 ? 1 : 0)
        if (d.dy === 100) {
            report({ workspace: 2 })
            finish(feedback().pending, 0)
        }
        rest()
        verify(!feedback().visible)
    }
    function test_corner_fallback_data() {
        const cases = []
        for (const [zone, x] of [["topLeft", 4], ["topRight", 1276]])
            for (const y of [50, 51]) cases.push({ tag: `${zone}-${y}`, zone, x, y })
        return cases
    }
    function test_corner_fallback(d) {
        const f = finger(0, d.x, d.y).to(d.x, d.y + 100)
        if (d.y === 50) {
            ipc("edge", "fallback", d.zone)
            compare(shell.surfaces.wanted, "none")
            verify(!shell.barVisible)
        }
        f.up()
        finish(feedback().pending, 0)
        report({ workspace: 2 })
        ipc("edge", "fallback", d.zone)
        compare(shell.barVisible, d.zone === "topLeft" && d.y === 51)
        compare(shell.surfaces.wanted, d.zone === "topRight" && d.y === 51 ? "controls" : "none")
        if (d.y === 50) {
            ipc("edge", "fallback", "top")
            compare(shell.surfaces.wanted, "launcher")
        }
        rest()
    }
    function test_bottom_corner_short_turn() {
        commands = []
        const f = finger(0, 1280 - 50, 796).to(930, 796).to(930, 776, 2)
        tryCompare(bead(), "hint", "overview")
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        f.up()
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        compare(commands.length, 0)
        ipc("edge", "fallback", "topRight")
        compare(shell.surfaces.wanted, "controls")
        wait(Logic.edgeDedupe + 50)
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "center")
        rest()
    }
    function test_bottom_just_outside_corner() {
        const f = finger(0, 1280 - 51, 796).to(929, 796)
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "center")
        f.up()
        finish(feedback().pending, 0)
        report({ window: 12 })
        rest()
    }
    function test_bottom_corner_cancel_data() {
        return [{ tag: "second finger" }, { tag: "unmapped", unmap: true }]
    }
    function test_bottom_corner_cancel(d) {
        commands = []
        const f = finger(0, d.unmap ? 1276 : 640, 796)
        if (d.unmap) {
            shell.niriState.ready = false
            compare(feedback().nav.swipe.fingers, 0)
            shell.niriState.ready = true
        } else {
            finger(1, 1276, 796).up()
            wait(Logic.edgeDedupe + 50)
            ipc("edge", "fallback", "right")
            compare(shell.surfaces.wanted, "none", "still down")
        }
        f.up()
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        compare(commands.length, 0)
        wait(Logic.edgeDedupe + 50)
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "center")
        rest()
    }
    function test_right_multitouch_and_takeover() {
        commands = []
        const f = finger(0, 1276, 440).to(990, 440)
        finger(1, 1276, 300).up()
        f.to(990, 320).up()
        ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        rest()
        const g = finger(0, 1276, 440).to(990, 440)
        ipc("control-center", "open")
        g.to(990, 320).up()
        compare(shell.surfaces.wanted, "controls")
        compare(commands.length, 0)
        rest()
        verify(!feedback().visible)
    }
    Touch { id: touch }
    function test_batched_center_lift_data() {
        return [{ tag: "enabled", mode: "1" }, { tag: "disabled", mode: "0" }, { tag: "turned", mode: "1", turn: true }]
    }
    function test_batched_center_lift(d) {
        Quickshell.navigation = d.mode
        try {
            const strip = host("edge:right")
            const send = (state, x, y, ms) => touch.send(strip, state, x, y, 10000 + ms)
            send(EventPoint.Pressed, 6, 400, 0)
            const elbow = d.turn ? -14 : 6
            const y = d.turn ? 200 : 400
            if (d.turn) {
                send(EventPoint.Updated, elbow, y, 100)
                tryCompare(bead(), "phase", "held")
            }
            send(EventPoint.Updated, elbow - 85, y, 250)
            tryVerify(() => strip.surface.pull?.dx === -85)
            compare(shell.surfaces.wanted, "center")
            wait(90)
            send(EventPoint.Updated, elbow - 101, y, 300)
            send(EventPoint.Released, elbow - 101, y, 550)
            compare(shell.surfaces.wanted, "none")
            rest()
        } finally {
            Quickshell.navigation = "1"
        }
    }
    function test_capture_only_for_visible_protected_feedback() {
        const glass = find(feedback().contentItem, i => "mipmap" in i)
        verify(!glass.mapped)
        try {
            glass.texture = test
            const a = finger(0, 4, 440).to(4, 420)
            tryCompare(bead(), "backdrop", test)
            Design.Compositor.liveCapture = false
            compare(bead().backdrop, null)
            verify(glass.mapped && !glass.live)
            a.up()
            tryCompare(glass, "mapped", false)
            const b = finger(0, 4, 440).to(4, 420)
            tryCompare(bead(), "phase", "held")
            verify(!glass.mapped && !bead().backdrop)
            b.up()
        } finally {
            glass.texture = null
            Design.Compositor.liveCapture = true
        }
    }
    function test_resistance_follows_the_action_not_the_edge() {
        report({ bounds: { left: true, right: false, down: false, up: true } })
        const w = feedback()
        const f = finger(0, 640, 796).to(550, 796)
        tryCompare(bead(), "resisted", true)
        compare(bead().hint, "column-right")
        f.to(550, 680)
        tryCompare(bead(), "hint", "overview")
        compare(bead().resisted, false)
        f.up()
        report({ overview: true })
        finish(w.pending, 0)
        compare(bead().phase, "popping")
        tryCompare(w, "visible", false)
    }
    function test_boundary_recoils_on_lift_but_still_dispatches() {
        report({ bounds: { down: false } })
        const w = feedback()
        const f = finger(0, 4, 440).to(4, 320)
        tryCompare(bead(), "resisted", true)
        compare(bead().hint, "workspace-down")
        f.up()
        compare(w.queue.length, 1)
        compare(w.queue[0].command[3], "focus-window-or-workspace-down")
        verify(w.queue[0].running)
        compare(bead().phase, "bumping")
        finish(w.queue[0], 0)
        tryCompare(w, "visible", false)
    }
    function test_queued_reverse_uses_updated_bounds() {
        report({ window: 10, bounds: { left: false, right: true } })
        const w = feedback()
        finger(0, 640, 796).to(520, 796).up()
        const first = w.pending
        finger(1, 640, 796).to(760, 796).up()
        compare(bead().phase, "held")
        verify(!bead().resisted)
        report({ window: 11, bounds: { left: true, right: false } })
        finish(first, 0)
        compare(w.pending.command[3], "focus-column-left")
        report({ window: 10 })
        finish(w.pending, 0)
        compare(bead().phase, "popping")
        tryCompare(w, "visible", false)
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
        tryCompare(bead(), "phase", "bumping", 1000)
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
        tryCompare(w, "visible", false)
        const d = finger(0, 4, 400).to(4, 300)
        shell.niriState.ready = false
        compare(w.nav.swipe.fingers, 0)
        verify(!w.visible)
        d.up()
        compare(commands.length, 0)
    }
    // ── one rule, the launcher's (launcher/Launcher.qml), on every edge.
    // `a` px along the edge from where it lands, `d` px into the screen.
    function on(zone, a, d) {
        return zone === "top" ? Qt.point(640 + a, d) : zone === "bottom" ? Qt.point(640 + a, 800 - d) : Qt.point(zone === "left" ? d : 1280 - d, 420 + a)
    }
    // where its middle is from the finger, once nothing moves: [along, inward].
    function offset(zone, a, d) {
        tryVerify(() => still(zone), 2000)
        const p = on(zone, a, d)
        if (zone === "top") return [launcherDrop().x - p.x, launcherDrop().y - p.y]
        const b = body(), c = b.mapToItem(feedback().contentItem, b.drop.x, b.drop.y)
        return zone === "bottom" ? [c.x - p.x, p.y - c.y] : [c.y - p.y, zone === "left" ? c.x - p.x : p.x - c.x]
    }
    function launcherDrop() { return host("launcher").hang }
    function body() { return bead().children.find(b => b.phase === "held") }
    property string was: ""
    function still(zone) {
        const now = JSON.stringify(zone === "top" ? launcherDrop() : body()?.drop), same = now === was
        was = now
        if (!same) wait(40)
        return same && now !== undefined
    }
    readonly property var inwardPath: [[0, 4], [2, 8], [4, 20], [-6, 40], [10, 60], [6, 80], [0, 97], [4, 70], [0, 20]]
    function replay(zone, path, into) {
        const out = [], at = on(zone, 0, 4)
        const f = finger(0, at.x, at.y)
        tryVerify(() => zone === "top" ? host("launcher").poured && !!launcherDrop() : !!body(), 600, "a rest shows it")
        for (const [a, d] of path) {
            const p = on(zone, a, d + (into ?? 0))
            f.to(p.x, p.y, 3)
            wait(30)
            out.push(offset(zone, a, d + (into ?? 0)))
        }
        // back, or it would open the launcher.
        f.to(at.x, at.y)
        f.up()
        return out
    }
    function test_offsets_are_the_launchers() {
        const top = replay("top", inwardPath)
        rest()
        // nothing to decide: in from the left leads nowhere.
        const left = replay("left", inwardPath)
        rest()
        console.log("OFFSETS inward", JSON.stringify({ path: inwardPath, top, left }))
        for (let i = 0; i < top.length; i++) for (const k of [0, 1])
            verify(Math.abs(top[i][k] - left[i][k]) < 1, `${inwardPath[i]}: ${top[i]} ${left[i]}`)
        // decided, it is the launcher's of a finger navLead px further in.
        const lead = Logic.navLead
        const along = [[14, 5], [22, 8], [28, 12], [24, 16], [30, 20]]
        const deeper = replay("top", along, lead)
        rest()
        const got = { top: deeper }
        for (const zone of ["bottom", "left", "right"]) {
            got[zone] = replay(zone, along)
            rest()
            for (let i = 0; i < along.length; i++) {
                verify(Math.abs(got[zone][i][0] - deeper[i][0]) < 1, `${zone} along ${along[i]}: ${got[zone][i]} ${deeper[i]}`)
                verify(Math.abs(got[zone][i][1] - lead - deeper[i][1]) < 1, `${zone} inward ${along[i]}: ${got[zone][i]} ${deeper[i]}`)
            }
        }
        const up = [[0, 9], [1, 16], [2, 30], [2, 45], [2, 51]]
        const upTop = replay("top", up, lead)
        rest()
        const upBottom = replay("bottom", up)
        rest()
        // the same finger on the top, for what the lead makes of it.
        const same = replay("top", up)
        rest()
        for (let i = 0; i < up.length; i++)
            verify(Math.abs(upBottom[i][0] - upTop[i][0]) < 1 && Math.abs(upBottom[i][1] - lead - upTop[i][1]) < 1, `up ${up[i]}: ${upBottom[i]} ${upTop[i]}`)
        console.log("OFFSETS decided", JSON.stringify({ along, got, up, upTop, upBottom, same }))
    }
    function test_shows_as_the_launcher_data() { return ["left", "right", "bottom"].map(zone => ({ tag: zone, zone })) }
    function test_shows_as_the_launcher(d) {
        const a = on(d.zone, 0, 4)
        const f = finger(0, a.x, a.y)
        wait(100)
        verify(!feedback().visible, "a tap shows nothing")
        tryCompare(bead(), "phase", "held", 300)
        compare(bead().hint, "")
        // held still, it moves nothing.
        tryCompare(Design.Motion, "active", 2)
        tryVerify(() => still(d.zone))
        const was = JSON.stringify(body().drop)
        let frames = 0
        const count = () => frames++
        feedback().afterAnimating.connect(count)
        wait(400)
        feedback().afterAnimating.disconnect(count)
        compare(JSON.stringify(body().drop), was)
        verify(frames <= 1, `${frames} frames`)
        f.up()
        tryCompare(feedback(), "visible", false)
        // 3px in, or along, needs no rest. in from the right is the center's.
        for (const [x, y] of d.zone === "right" ? [[4, 5], [-4, 5]] : [[0, 7], [4, 5], [-4, 5]]) {
            const p = on(d.zone, x, y)
            const g = finger(1, a.x, a.y).to(p.x, p.y, 1)
            tryCompare(bead(), "phase", "held", 120)
            g.up()
            tryCompare(feedback(), "visible", false)
        }
    }
    readonly property var ways: [
        { zone: "left", to: [100, 14], action: "focus-window-or-workspace-up" },
        { zone: "left", to: [-100, 14], action: "focus-window-or-workspace-down" },
        { zone: "right", to: [100, 14], action: "focus-window-or-workspace-up" },
        { zone: "right", to: [-100, 14], action: "focus-window-or-workspace-down" },
        { zone: "bottom", to: [100, 14], action: "focus-column-left" },
        { zone: "bottom", to: [-100, 14], action: "focus-column-right" },
        { zone: "bottom", to: [4, 120], action: "toggle-overview" }
    ].map(w => Object.assign(w, { tag: w.zone + " " + w.to.join() }))
    function go(f, zone, a, d, steps) { const p = on(zone, a, d); f.to(p.x, p.y, steps); return f }
    function begin(zone) { const p = on(zone, 0, 4); commands = []; return finger(0, p.x, p.y) }
    function confirm() {
        for (const run of [...feedback().queue]) finish(run, 0)
        report({ workspace: shell.niriState.focus.workspace + 1 })
        rest()
    }
    function test_back_and_forward_data() { return ways }
    function test_back_and_forward(d) {
        const f = go(begin(d.zone), d.zone, ...d.to)
        tryVerify(() => body()?.torn && body().drop.tear === 1)
        const one = body(), back = d.to.map((v, i) => i ? 4 + (v - 4) * 0.12 : v * 0.12)
        go(f, d.zone, ...back)
        tryVerify(() => !one.torn && one.drop.tear === 0, 1000, "rejoins")
        compare(body(), one)
        f.up()
        compare(commands.length, 0)
        rest()
        const g = go(begin(d.zone), d.zone, ...d.to)
        go(go(g, d.zone, ...back), d.zone, ...d.to)
        tryVerify(() => body()?.torn, 1000, "tears again")
        g.up()
        compare(commands.map(c => c[3]), [d.action])
        confirm()
    }
    function test_long_hold_acts_once_data() { return ways.filter((w, i) => i % 2 === 0) }
    function test_long_hold_acts_once(d) {
        const f = go(begin(d.zone), d.zone, ...d.to)
        wait(5000)
        compare(bead().phase, "held")
        verify(body().torn)
        compare(commands.length, 0)
        f.up()
        compare(commands.map(c => c[3]), [d.action])
        // whatever lisgd says of it.
        if (d.zone === "right") ipc("edge", "fallback", "right")
        compare(shell.surfaces.wanted, "none")
        compare(commands.length, 1)
        confirm()
    }
    function test_wobble_keeps_the_bead_data() { return ways }
    function test_wobble_keeps_the_bead(d) {
        const f = go(begin(d.zone), d.zone, ...d.to)
        tryVerify(() => body()?.torn)
        const one = body(), up = d.to[1] > 100
        for (const [a, i] of [[6, -9], [-8, 7], [13, -14], [-13, 15], [2, 3], [0, 0]]) {
            // across the way it goes, and back along it.
            go(f, d.zone, d.to[0] + (up ? a : i), d.to[1] + (up ? i : Math.abs(a)), 2)
            wait(16)
            compare(body(), one)
            fuzzyCompare(one.drop.x, one.turned(on(d.zone, d.to[0] + (up ? a : i), 0)).x, 0.6)
        }
        f.up()
        compare(commands.map(c => c[3]), [d.action])
        confirm()
    }
    // wherever it goes, to the lift: one bead, on the finger, the last way's action.
    function test_turns_every_way_data() {
        return [
            { tag: "left", zone: "left", path: [[-90, 10], [-90, 100], [20, 100], [20, 30], [-70, 30]], action: "focus-window-or-workspace-down" },
            { tag: "bottom", zone: "bottom", path: [[90, 10], [90, 150], [-60, 150], [-60, 40], [-60, 160]], action: "toggle-overview" },
            { tag: "bottom, down again", zone: "bottom", path: [[0, 150], [0, 60], [0, 4]], action: "" }
        ]
    }
    function test_turns_every_way(d) {
        const f = begin(d.zone)
        let one = null
        for (const [a, i] of d.path) {
            go(f, d.zone, a, i, 8)
            tryVerify(() => { one = one ?? body(); return !!one })
            compare(body(), one)
            verify(feedback().visible)
            if (!bead().resisted) tryVerify(() => Math.abs(one.drop.x - one.turned(on(d.zone, a, i)).x) < 0.6, 600, "left behind")
            wait(60)
        }
        f.up()
        compare(commands.map(c => c[3]), d.action ? [d.action] : [])
        if (d.action) confirm()
        else rest()
    }
    function test_inward_from_the_left_leads_nowhere() {
        const f = go(begin("left"), "left", 2, 220)
        tryVerify(() => bead().resisted)
        wait(1700)
        compare(bead().phase, "held")
        compare(bead().hint, "")
        compare(body().drop.tear, 0)
        const near = body().drop.y
        go(f, "left", 2, 420)
        tryVerify(() => body().drop.y > near + 10, 600, "ever less, never none")
        verify(body().drop.y < 300)
        f.up()
        rest()
        compare(commands.length, 0)
        compare(shell.surfaces.wanted, "none")
    }
    // both lower corners, as deep into them as a finger gets: the bead stays on the output.
    function test_corners_data() { return [{ tag: "left", x: 6, way: 1 }, { tag: "right", x: 1274, way: -1 }] }
    function test_corners(d) {
        commands = []
        const f = finger(0, d.x, 797).to(d.x, 740)
        tryVerify(() => !!body())
        const inside = () => {
            const b = body(), c = b.mapToItem(feedback().contentItem, b.drop.x, b.drop.y)
            verify(c.x - b.drop.r >= 0 && c.x + b.drop.r <= 1280, `${c} ${b.drop.r}`)
        }
        tryVerify(() => body().torn)
        inside()
        f.to(d.x + d.way * 120, 740)
        tryVerify(() => body().torn && still("bottom"))
        inside()
        compare(bead().hint, d.way > 0 ? "column-left" : "column-right")
        f.up()
        compare(commands.map(c => c[3]), [d.way > 0 ? "focus-column-left" : "focus-column-right"])
        for (const run of [...feedback().queue]) finish(run, 0)
        report({ window: shell.niriState.focus.window + 1 })
        rest()
    }
    function test_rotation_resets_a_held_bead() {
        const f = go(begin("bottom"), "bottom", 4, 120)
        tryVerify(() => body()?.torn)
        Quickshell.screen.orientation = 1
        compare(bead().phase, "idle")
        verify(!feedback().visible)
        Quickshell.screen.orientation = 0
        f.up()
        compare(commands.length, 0)
    }
    function test_new_contact_during_the_last_end() {
        const f = go(begin("bottom"), "bottom", 100, 14)
        tryVerify(() => body()?.torn)
        f.up()
        const p = on("left", 0, 4)
        const g = go(finger(1, p.x, p.y), "left", 100, 14)
        tryVerify(() => body()?.zone === "left")
        compare(bead().hint, "workspace-up")
        g.up()
        for (const run of [...feedback().queue]) { finish(run, 0); report({ workspace: shell.niriState.focus.workspace + 1, window: shell.niriState.focus.window + 1 }) }
        tryVerify(() => commands.length === 2, 1000)
        compare(commands.map(c => c[3]), ["focus-column-left", "focus-window-or-workspace-up"])
        for (const run of [...feedback().queue]) finish(run, 0)
        report({ workspace: shell.niriState.focus.workspace + 1 })
        rest()
    }
    // the bead is gone before the panel has come far.
    function test_panel_handover() {
        Quickshell.captures = true
        try {
            const s = host("edge:right").surface
            const f = go(begin("right"), "right", 120, 10)
            tryVerify(() => body()?.torn)
            go(f, "right", 120, 60, 4)
            tryVerify(() => s.mapped && s.revealed && s.pull)
            tryCompare(feedback(), "visible", false, 250)
            compare(bead().phase, "idle")
            go(f, "right", 120, 300)
            verify(!feedback().visible)
            f.up()
            rest()
            verify(shell.centerOpen)
            compare(commands.length, 0)
        } finally { Quickshell.captures = false }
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
