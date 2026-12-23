// the launcher's droplet: a pull from the top's middle, in the real shell.qml
// (./ShellCase.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import "design" as Design

ShellCase {
    id: test
    name: "droplet"

    property var focused: []
    function launcher() { return host("launcher") }
    function backdrop() { return find(launcher().contentItem, i => "mipmap" in i) }
    function morph() { return launcher().data.find(d => "tuning" in d && !("travel" in d)) }
    function takes() { return launcher().mask.item.width > 0 }
    function keys() { return launcher().wlr_keyboardFocus !== WlrKeyboardFocus.None }
    readonly property var none: ({ bar: false, full: false, owner: "none", prompt: null, notices: [] })
    function opened(what) {
        rest()
        const l = launcher()
        verify(l.visible && takes() && keys() && shell.launcherOpen, what)
        compare(l.poured, false, what)
        compare(JSON.stringify(l.card), JSON.stringify({ x: 0, y: 0, width: l.card.width, height: l.card.height }), what)
    }
    function gone(what) {
        compare(shell.surfaces.wanted, "none", what)
        verify(!takes() && !keys(), what)
        rest()
        verify(!launcher().visible, what)
    }

    function test_pull_opens() {
        const f = finger(0, 640, 4)
        compare(f.on, "edge:top")
        f.to(640, 60)
        const l = launcher()
        verify(l.visible && l.poured && !l.torn)
        verify(!takes() && !keys(), "not under the finger")
        sweep(none, "hanging", true)
        wait(200)
        verify(Math.abs(l.slide.position * 96 - 60) < 1.5, "the drop is under the finger: " + l.slide.position * 96)
        f.to(700, 60)
        wait(20)
        verify(Math.abs(l.dropX - 700) < 1, "sideways too: " + l.dropX)
        compare(morph().position, 0)
        f.to(700, 140)
        wait(20)
        verify(l.torn)
        verify(!takes() && !keys(), "still not")
        sweep(none, "torn off", true)
        wait(500)
        const y = l.slide.position
        f.to(700, 240)
        wait(20)
        verify(l.slide.position > y, "it still follows")
        f.up()
        verify(keys(), "from the release")
        verify(takes())
        sweep({ bar: false, full: false, owner: "launcher", prompt: null, notices: [] }, "let go", true)
        opened("at rest")
        ipc("edge", "fallback", "top")
        compare(shell.surfaces.wanted, "launcher")
    }
    function test_let_go_early() {
        let had = false
        const l = launcher()
        const watch = () => had = had || takes() || keys()
        l.wlr_keyboardFocusChanged.connect(watch)
        l.mask.itemChanged.connect(watch)
        const f = finger(0, 640, 4).to(640, 80)
        wait(150)
        f.up()
        verify(l.visible, "it goes back in")
        ipc("edge", "fallback", "top")
        gone("let go at 80px")
        verify(!had, "never, not even in between")
    }
    function test_reversed() {
        const f = finger(0, 640, 4).to(640, 130)
        wait(200)
        const l = launcher()
        verify(l.torn && morph().position > 0.5)
        f.to(640, 80)
        wait(20)
        verify(l.torn, "not at the first px back")
        f.to(640, 60)
        wait(20)
        verify(!l.torn, "taken back")
        const m = morph().position
        f.to(640, 130)
        wait(20)
        verify(l.torn, "and off again, from where it was: " + m)
        f.to(640, 40)
        wait(150)
        f.up()
        gone("reversed")
    }
    function test_flick() {
        for (const steps of [2, 3, 5]) {
            const f = finger(0, 640, 4).to(640, 70, steps).up()
            compare(shell.surfaces.wanted, "launcher", steps + " steps")
            opened(steps + " steps")
            ipc("launcher", "close")
            rest()
        }
    }
    // ── the traps
    // a window that maps is a px high until niri says how big it is.
    function test_flick_while_the_window_has_no_size() {
        const f = finger(0, 640, 4).to(640, 24, 3)
        const l = launcher(), height = l.height
        tryVerify(() => l.visible, 100)
        l.height = 1
        f.to(640, 45, 2)
        l.height = height
        f.to(640, 70, 2).up()
        verify(l.slide.velocity > 5, "the finger's speed: " + l.slide.velocity)
        opened("a flick")
    }
    function test_released_before_the_capture() {
        Quickshell.captures = false
        const f = finger(0, 640, 4).to(640, 80, 4).up()
        const l = launcher()
        compare(shell.surfaces.wanted, "launcher")
        verify(l.visible && l.slide.position > 0, "black needs none")
        verify(keys(), "but the keys are its own")
        wait(150)
        compare(morph().position, 0, "it stays a drop until there is something to see through it")
        l.activate({ key: "x", action: { kind: "exec", steps: [["false"]] } })
        verify(shell.launcherOpen, "and runs nothing")
        backdrop().landed = true
        opened("then it opens")
    }
    // a capture that can't leave the drop out waits, as ever.
    function test_frozen_glass_waits_for_its_capture() {
        Quickshell.captures = false
        backdrop().live = false
        const f = finger(0, 640, 4).to(640, 120, 6)
        const l = launcher()
        verify(l.visible && !l.slide.revealed)
        compare(l.slide.position, 0)
        backdrop().landed = true
        wait(200)
        verify(l.slide.position > 1 && l.torn)
        f.up()
        opened("caught up")
    }
    function test_second_finger() {
        const f = finger(0, 640, 4).to(640, 120)
        const g = finger(1, 700, 4)
        compare(g.on, "edge:top")
        compare(shell.surfaces.wanted, "none")
        f.up()
        g.to(700, 200)
        compare(shell.surfaces.wanted, "none", "the one that is left doesn't take over")
        g.up()
        gone("a second finger")
        finger(2, 640, 4).to(640, 130).up()
        opened("and a new one works")
    }
    function test_closed_mid_drag_then_a_new_pull() {
        const old = finger(0, 640, 4).to(640, 130)
        ipc("launcher", "close")
        verify(!keys())
        verify(launcher().visible, "leaving")
        old.to(640, 200)
        compare(shell.surfaces.wanted, "none", "that finger is done")
        old.up()
        const f = finger(1, 640, 4).to(640, 50)
        compare(shell.surfaces.wanted, "launcher")
        compare(launcher().slide.holder, "strip")
        f.to(640, 130).up()
        opened("the new one's")
    }
    function test_late_reports() {
        const f = finger(0, 640, 4).to(640, 130)
        ipc("edge", "fallback", "top")
        f.up()
        ipc("launcher", "close")
        wait(45)
        ipc("edge", "fallback", "top")
        compare(shell.surfaces.wanted, "none", "closed before the report")
        verify(!shell.barVisible)
        rest()
        wait(300)
        ipc("edge", "fallback", "top")
        compare(shell.surfaces.wanted, "launcher", "one of a swipe nobody followed")
        opened("by lisgd")
        ipc("launcher", "close")
        rest()
        ipc("edge", "fallback", "topLeft")
        verify(shell.barVisible)
        ipc("edge", "fallback", "topLeft")
        verify(shell.barVisible, "an edge only opens")
    }
    function test_velocity_is_the_fingers() {
        Quickshell.captures = false
        backdrop().live = false
        const f = finger(0, 640, 4).to(640, 100, 8)
        wait(200)
        backdrop().landed = true
        f.up()
        compare(shell.surfaces.wanted, "launcher")
        verify(Math.abs(launcher().slide.velocity) < 0.5, "not the catching up's: " + launcher().slide.velocity)
        opened("from rest")
    }
    function test_leaving_lets_go_of_what_is_pressed() {
        open("launcher")
        const l = launcher()
        const row = find(l.contentItem, i => "opensStep" in i && i.visible && i.height > 20)
        verify(row)
        const p = row.mapToItem(null, 60, row.height / 2)
        const calls = l.trail.length
        const f = finger(0, p.x, p.y)
        compare(f.on, "launcher")
        ipc("launcher", "close")
        wait(30)
        ipc("launcher", "open")
        f.up()
        wait(20)
        verify(shell.launcherOpen, "a row")
        compare(l.trail.length, calls)
        rest()
        const g = finger(1, 100, 400)
        ipc("launcher", "close")
        g.up()
        ipc("launcher", "open")
        rest()
        tap(p.x, p.y)
        verify(!shell.launcherOpen || l.trail.length > calls, "and works again")
    }
    function test_hidden_under_a_finger() {
        const f = finger(0, 640, 4).to(640, 130)
        _niri().fullscreen = true
        compare(shell.surfaces.wanted, "none")
        gone("a game came")
        verify(!host("edge:top").visible)
        ipc("edge", "fallback", "top")
        wait(320)
        ipc("edge", "fallback", "top")
        opened("over it, on release")
    }
    function _niri() { return shell.data.find(d => "fullscreen" in d) }

    // ── beside the others
    function test_hand_over() {
        for (const owner of ["controls", "center"]) {
            open(owner)
            const f = finger(0, 640, 4).to(640, 130)
            compare(f.on, "edge:top", owner)
            compare(shell.surfaces.wanted, "launcher")
            f.up()
            opened("over " + owner)
            for (const n of ["control-center", "notification-center"]) verify(!host(n).visible, n)
            ipc("launcher", "close")
            rest()
        }
        const g = finger(1, 640, 4).to(640, 130)
        ipc("control-center", "open")
        g.to(640, 300).up()
        compare(shell.surfaces.wanted, "controls", "taken")
        verify(!keys())
        for (let i = 0; i < 60 && launcher().visible; i++) { verify(!panel().visible, "one at a time"); wait(8) }
        rest()
        verify(panel().visible && !launcher().visible)
        const h = finger(2, 1100, 4)
        tap(640, 4)
        h.up()
    }
    function test_let_go_before_the_others_have_left() {
        open("controls")
        finger(0, 640, 4).to(640, 70, 3).up()
        verify(panel().visible && !launcher().visible)
        tryVerify(() => launcher().visible, 1500)
        verify(launcher().poured, "it comes out of the edge")
        opened("late")
    }
    function test_under_the_prompt() {
        registry.displaysPrompt = { output: "eDP-1", label: "scale" }
        wait(30)
        const f = finger(0, 400, 4).to(400, 130)
        wait(300)
        verify(!launcher().visible, "waits")
        f.up()
        wait(100)
        verify(!launcher().visible)
        registry.displaysPrompt = null
        opened("then it comes")
    }
    function test_from_the_bar() {
        ipc("bar", "show")
        rest()
        let f = finger(0, 640, 10).to(640, 60)
        compare(f.on, "bar")
        verify(launcher().visible && !takes())
        wait(200)
        verify(Math.abs(launcher().slide.position * 96 - 60) < 1.5)
        f.to(640, 130).up()
        ipc("edge", "fallback", "top")
        opened("over the bar")
        verify(shell.barVisible)
        f = finger(1, 640, 10).to(640, 200)
        f.up()
        ipc("edge", "fallback", "top")
        compare(shell.surfaces.wanted, "launcher", "an edge only opens")
        tap(640, 10)
        compare(shell.surfaces.wanted, "none")
        rest()
        f = finger(2, 640, 10).to(640, 60)
        ipc("bar", "hide")
        compare(shell.surfaces.wanted, "none", "the bar left under it")
        f.up()
        rest()
        ipc("bar", "show")
        rest()
        finger(3, 640, 28).to(640, 2).up()
        verify(!shell.barVisible, "a drag up still closes the bar")
    }
    // lisgd's edge is deeper than the strip.
    function test_down_the_open_launcher() {
        open("launcher")
        const f = finger(0, 200, 20).to(200, 300)
        compare(f.on, "launcher")
        verify(launcher().following)
        f.up()
        compare(shell.surfaces.wanted, "launcher", "a swipe is no tap outside")
        ipc("launcher", "close")
        ipc("edge", "fallback", "top")
        compare(shell.surfaces.wanted, "none")
        rest()
        open("launcher")
        tap(640, 4)
        compare(shell.surfaces.wanted, "launcher", "a tap on its margin")
        tap(200, 300)
        compare(shell.surfaces.wanted, "none")
    }
    // ── by key: in place, on the same spring, whole from the start.
    function test_open_by_key() {
        const l = launcher(), seen = []
        l.slide.positionChanged.connect(() => seen.push(l.slide.position))
        ipc("launcher", "open")
        verify(keys(), "at once")
        verify(!l.poured)
        rest()
        verify(seen.length > 5, "in steps: " + seen.length)
        for (let i = 1; i < seen.length; i++) verify(seen[i] >= seen[i - 1] - 0.001)
        compare(morph().position, 0)
        opened("by key")
        ipc("launcher", "close")
        verify(l.visible && !takes() && !keys(), "the exit plays, without taking anything")
        wait(60)
        const at = l.slide.position, v = l.slide.velocity
        verify(at > 0 && at < 1 && v < 0)
        ipc("launcher", "open")
        compare(l.slide.position, at)
        compare(l.slide.velocity, v, "it turns around")
        opened("again")
    }
    function test_a_tap_mid_morph_runs_nothing() {
        finger(0, 640, 4).to(640, 70, 3).up()
        verify(morph().position < 0.5)
        tap(640, 400)
        verify(launcher().visible)
        compare(launcher().trail.length, 1)
        compare(Quickshell.launched.length, 0)
        rest()
    }
}
