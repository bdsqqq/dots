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
        verify(Math.abs(l.slide.position * 100 - 60) < 1.5, "the drop follows the finger: " + l.slide.position * 100)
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
        sweep(none, "taken", true)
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
        verify(Math.abs(launcher().slide.position * 100 - 60) < 1.5)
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

    // ── what a review found
    function row(is) { return find(launcher().contentItem, i => "opensStep" in i && i.visible && is(i)) }
    function middle(item) { return item.mapToItem(null, item.width / 2, item.height / 2) }
    // a step has fewer rows than the root: the panel shrinks under the finger.
    function test_a_tap_into_a_step_stays_open_data() { return [{ tag: "network" }, { tag: "bluetooth" }, { tag: "shell" }] }
    function test_a_tap_into_a_step_stays_open(d) {
        open("launcher")
        const l = launcher()
        const is = r => r.action.kind === "enter" && r.title.toLowerCase() === d.tag
        const index = l.shown.findIndex(is)
        verify(index >= 0, JSON.stringify(l.shown.map(r => r.title)))
        const list = find(l.contentItem, i => "rowHeight" in i && "contentY" in i)
        list.positionViewAtIndex(index, ListView.End)
        wait(20)
        const height = l.card.height
        const p = middle(row(i => is(i.modelData)))
        tap(p.x, p.y)
        verify(shell.launcherOpen, "still open")
        compare(l.trail.length, 2)
        wait(20)
        verify(l.card.height < height, "it did shrink")
        tap(100, 700)
        verify(!shell.launcherOpen, "outside is outside")
    }
    function test_no_row_takes_a_tap_on_its_way() {
        const l = launcher()
        let tapped = 0, above = 0
        for (let k = 0; k < 12; k++) {
            finger(0, 640, 4).to(640, 70, 3).up()
            wait(16 * k)
            const r = row(i => i.height > 20)
            if (morph().position < 0.9 && r) {
                const p = middle(r), c = l.card, stack = l.contentItem.children.find(i => "seam" in i)
                if (p.x > stack.x + c.x && p.x < stack.x + c.x + c.width && p.y > stack.y + c.y && p.y < stack.y + c.y + c.height) {
                    tapped++
                    if (p.y < stack.y) above++
                    const m = morph().position
                    tap(p.x, p.y)
                    verify(shell.launcherOpen && l.trail.length === 1 && Quickshell.launched.length === 0, "ran at " + m)
                }
            }
            ipc("launcher", "close")
            rest()
        }
        verify(tapped > 2, "tapped " + tapped)
        verify(above > 0, "over the resting panel's top")
        // the keys do not wait for it.
        finger(0, 640, 4).to(640, 70, 3).up()
        verify(morph().position < 0.5)
        l.activate({ key: "x", action: { kind: "exec", steps: [["true"]] } })
        verify(!shell.launcherOpen, "Enter ran it")
    }
    // the bar's own pull is long over when the bar leaves.
    function test_the_leaving_bar_leaves_a_pull_alone_data() {
        return [{ tag: "launcher", x: 640, name: "launcher" }, { tag: "controls", x: 1100, name: "control-center" }]
    }
    function test_the_leaving_bar_leaves_a_pull_alone(d) {
        ipc("bar", "show")
        rest()
        ipc("bar", "hide")
        wait(40)
        const w = host(d.name), f = finger(0, d.x, 4).to(d.x, 60)
        verify(f.on.startsWith("edge:top"), f.on)
        verify(host("bar").visible && w.visible, "still leaving")
        tryVerify(() => !host("bar").visible, 2000)
        wait(100)
        verify(w.slide.holder === "strip" && !w.slide.usable, "still the finger's")
        const at = w.slide.position
        f.to(d.x, 40)
        wait(100)
        verify(w.slide.position < at, "and follows it")
        f.up()
        compare(shell.surfaces.wanted, "none", "it was put back")
    }
    function test_the_leaving_strip_leaves_a_pull_alone_data() { return test_the_leaving_bar_leaves_a_pull_alone_data() }
    function test_the_leaving_strip_leaves_a_pull_alone(d) {
        ipc("bar", "show")
        rest()
        const w = host(d.name), f = finger(0, d.x, 10).to(d.x, 60)
        compare(f.on, "bar")
        // its last move comes a frame late, and would take the pull back.
        wait(50)
        _niri().fullscreen = true
        verify(!host("edge:topRight").visible)
        wait(100)
        verify(w.slide.holder === "strip" && !w.slide.usable, "still the finger's")
        f.to(d.x, 300).up()
        compare(shell.surfaces.wanted, d.tag, "from the release")
    }
    // what is drawn of the launcher: where, and how much.
    function look() {
        const l = launcher(), stack = l.contentItem.children.find(i => "seam" in i)
        const glass = find(stack, i => "shapes" in i && "backdrop" in i)
        return { x: stack.x + l.card.x, y: stack.y + l.card.y, width: l.card.width, height: l.card.height, there: glass.progress * glass.opacity }
    }
    function test_a_pull_catches_the_exit_data() { return [{ tag: "at once", ms: 0 }, { tag: "early", ms: 30 }, { tag: "half", ms: 90 }, { tag: "late", ms: 170 }] }
    function test_a_pull_catches_the_exit(d) {
        open("launcher")
        const l = launcher()
        let last = look(), caught = null
        const before = () => { if (!l.poured) last = look() }
        // the launcher's own handler has run, and no frame yet.
        const after = () => { if (caught === null && l.poured) caught = look() }
        l.slide.positionChanged.connect(before)
        l.slide.holderChanged.connect(after)
        ipc("launcher", "close")
        wait(d.ms)
        const f = finger(0, 640, 4).to(640, 25, 3)
        verify(l.visible)
        verify(l.poured && caught !== null, "a drop")
        l.slide.positionChanged.disconnect(before)
        l.slide.holderChanged.disconnect(after)
        for (const k of ["x", "y", "width", "height"]) verify(Math.abs(caught[k] - last[k]) < 0.5, k + " jumped: " + JSON.stringify(last) + " to " + JSON.stringify(caught))
        verify(Math.abs(caught.there - last.there) < 0.01, "flashed: " + last.there + " to " + caught.there)
        f.to(640, 50)
        wait(350)
        const drop = look()
        verify(drop.width < 104 && drop.height < 104 && drop.there > 0.98, "a drop at 50px: " + JSON.stringify(drop))
        verify(Math.abs(drop.x + drop.width / 2 - 640) < 2)
        verify(!takes() && !keys())
        f.to(640, 140).up()
        opened("and it opens")
    }
    function test_a_pull_catches_a_drop_going_back_in() {
        const first = finger(0, 500, 4).to(500, 80)
        // let go at speed it would open.
        wait(150)
        first.up()
        const l = launcher()
        wait(30)
        verify(l.visible && l.poured && !shell.launcherOpen)
        const centre = () => { const k = look(); return k.x + k.width / 2 }
        const seen = [centre()]
        const f = finger(1, 640, 4)
        for (let y = 8; y <= 60; y += 4) { f.to(640, y, 1); seen.push(centre()) }
        for (const end = Date.now() + 200; Date.now() < end;) { seen.push(centre()); wait(4) }
        verify(Math.abs(centre() - 640) < 2, centre())
        for (let i = 1; i < seen.length; i++) verify(Math.abs(seen[i] - seen[i - 1]) < 110, "jumped " + seen[i - 1] + " to " + seen[i])
        f.up()
    }
    function test_a_press_from_before_is_not_its_tap() {
        open("launcher")
        const f = finger(0, 100, 400)
        ipc("launcher", "close")
        wait(30)
        ipc("launcher", "open")
        wait(30)
        f.up()
        verify(shell.launcherOpen, "that one was the last one's")
        rest()
        tap(100, 400)
        verify(!shell.launcherOpen)
    }
    function test_asked_for_by_name_mid_pull() {
        const f = finger(0, 640, 4).to(640, 50)
        ipc("launcher", "search", "network")
        f.to(640, 30).up()
        verify(shell.launcherOpen, "the finger has no say")
        verify(keys() && takes())
        compare(launcher().query, "network")
        ipc("edge", "fallback", "top")
        opened("searching")
        ipc("launcher", "close")
        rest()
        const g = finger(1, 1100, 4).to(1100, 60)
        ipc("controls", "detail", "wifi")
        g.up()
        verify(shell.controlCenterOpen, "the controls too")
        ipc("control-center", "close")
        rest()
        const h = finger(2, 1277, 400).to(1200, 400)
        ipc("notifications", "open")
        h.up()
        verify(shell.centerOpen, "and the center")
    }
    // the next one doesn't wait for the exit.
    function test_what_comes_next_comes_soon_data() { return [{ tag: "over it", close: false }, { tag: "after it", close: true }] }
    function test_what_comes_next_comes_soon(d) {
        open("launcher")
        const l = launcher(), press = Date.now()
        if (d.close) ipc("launcher", "close")
        ipc("control-center", "open")
        verify(!takes() && !keys())
        while (!panel().visible && Date.now() - press < 1500) wait(4)
        const came = Date.now() - press, over = l.visible
        tryVerify(() => !l.visible, 1500)
        console.info("exit: the controls map after", came, "ms, the launcher has gone after", Date.now() - press)
        verify(came < 300, came + "ms")
        verify(over, "the exit still plays")
        rest()
        verify(shell.controlCenterOpen && panel().visible)
        sweep({ bar: false, full: false, owner: "controls", prompt: null, notices: [] }, "the controls'", true)
        // and back, with the launcher asked for while it is still leaving.
        ipc("control-center", "close")
        rest()
        open("launcher")
        ipc("control-center", "open")
        tryVerify(() => panel().visible, 1000)
        verify(l.visible)
        ipc("launcher", "open")
        verify(!panel().slide.usable)
        opened("the last one asked for")
        verify(!panel().visible)
    }
    // frozen glass would have the exit in its picture.
    function test_frozen_glass_waits_for_the_exit() {
        Design.Compositor.liveCapture = false
        open("launcher")
        ipc("control-center", "open")
        for (let i = 0; i < 200 && !panel().visible; i++) wait(8)
        const both = launcher().visible
        Design.Compositor.liveCapture = true
        verify(panel().visible && !both)
    }
    // ── a pull while the launcher is still leaving and another one has the screen.
    // a drop is 102px wide.
    readonly property int widest: 104
    function pulled_during_the_overlap() {
        const l = launcher()
        verify(l.visible && !shell.launcherOpen, "still leaving")
        const f = finger(0, 640, 4).to(640, 44, 3)
        compare(f.on, "edge:top")
        let grown = 0, left = false, least = Infinity
        for (const end = Date.now() + 1500; Date.now() < end;) {
            if (!l.visible) { left = true; least = Infinity }
            else {
                const k = look()
                // what it was as it left may still be there, smaller and smaller.
                if (k.width > Math.max(widest, left ? 0 : least + 1)) grown = Math.max(grown, k.width)
                least = Math.min(least, k.width)
            }
            wait(4)
        }
        verify(shell.launcherOpen && l.visible && l.slide.holder === "strip")
        verify(grown === 0, "wider than the drop: " + grown)
        verify(l.poured && !l.torn && look().width <= widest, "a drop: " + JSON.stringify(look()))
        verify(Math.abs(l.slide.position * 100 - 44) < 1.5 && Math.abs(l.dropX - 640) < 1, "under the finger")
        f.to(640, 140).up()
        opened("and it opens")
    }
    function test_a_pull_during_the_overlap_data() {
        const out = []
        for (const owner of ["center", "controls"]) for (const ms of [0, 60, 120]) out.push({ tag: owner + " " + ms, owner: owner, ms: ms })
        return out
    }
    function test_a_pull_during_the_overlap(d) {
        open("launcher")
        ipc(d.owner === "center" ? "notifications" : "control-center", "open")
        tryVerify(() => shell.surfaces.granted === d.owner, 1000)
        wait(d.ms)
        if (!launcher().visible) skip("it had left")
        pulled_during_the_overlap()
    }
    function test_a_notice_arrives_under_the_pull() {
        // the first one ever is slow to draw.
        send().closed(2)
        wait(600)
        open("launcher")
        ipc("launcher", "close")
        send()
        for (const end = Date.now() + 1000; !host("notifications").visible && Date.now() < end;) wait(2)
        verify(host("notifications").visible)
        // so that the exit is over before the settle the notice costs.
        wait(105)
        pulled_during_the_overlap()
    }
    // let go before its turn: it opens, from wherever it is.
    function test_let_go_during_the_overlap() {
        for (const depth of [70, 40]) {
            open("launcher")
            ipc("notifications", "open")
            tryVerify(() => shell.centerOpen, 1000)
            verify(launcher().visible)
            finger(0, 640, 4).to(640, depth, 3).up()
            if (shell.surfaces.wanted === "launcher") opened("let go at " + depth)
            else gone("let go at " + depth)
            ipc("launcher", "close")
            rest()
        }
    }
    // the drawn size, frame by frame.
    property var jumps: []
    property var last: null
    FrameAnimation {
        id: frames
        onTriggered: {
            if (test.windows.length === 0) return
            const l = test.launcher()
            if (!l.visible) { test.last = null; return }
            const k = test.look()
            k.t = Date.now()
            const was = test.last
            // the fastest spring moves the panel's 480px at under 4 px/ms, but
            // after a slow frame it catches up in one 1ms later.
            const ms = was ? k.t - was.t : 0
            if (was) for (const side of ["width", "height"])
                if (Math.abs(k[side] - was[side]) > Math.max(130, 40 + 5 * ms)) test.jumps.push(side + " " + was[side].toFixed() + " to " + k[side].toFixed() + " in " + ms.toFixed() + "ms")
            test.last = k
        }
    }
    function watch_size(on) {
        last = null
        if (on) {
            jumps = []
            // gone and back between two frames, it is another one.
            const l = launcher()
            l.visibleChanged.connect(() => { if (!l.visible) test.last = null })
        }
        frames.running = on
    }
    function type(text) {
        const watched = frames.running
        // the rows are its size, by design, while it is typed in.
        frames.running = false
        launcher().query = text
        wait(40)
        last = null
        frames.running = watched
    }
    function test_the_caught_panel_keeps_its_size_data() {
        const out = []
        for (const how of ["pull", "key"]) for (const ms of [0, 50, 125, 200]) out.push({ tag: how + " " + ms, pull: how === "pull", ms: ms })
        return out
    }
    function test_the_caught_panel_keeps_its_size(d) {
        open("launcher")
        const l = launcher(), full = l.card.height
        type("zzzzqqqq")
        verify(l.shown.length === 0 && l.card.height < full - 200)
        rest()
        ipc("launcher", "close")
        wait(d.ms)
        if (!l.visible) skip("it had left")
        const was = look()
        let caught = null
        const note = () => { if (caught === null && shell.launcherOpen) caught = look() }
        l.queryChanged.connect(note)
        watch_size(true)
        const f = d.pull ? finger(0, 640, 4).to(640, 44, 3) : null
        if (!d.pull) ipc("launcher", "open")
        l.queryChanged.disconnect(note)
        verify(caught !== null)
        verify(caught.height <= was.height + 1, "at once: " + was.height + " to " + caught.height)
        wait(600)
        if (f) {
            verify(look().width <= widest)
            f.to(640, 140).up()
        }
        rest()
        watch_size(false)
        compare(jumps.join(), "")
        compare(l.card.height, full, "all of its rows again")
        opened("then")
    }
    // an exit that never comes to rest still ends.
    function test_an_exit_that_stalls_ends() {
        for (const next of ["none", "controls"]) {
            open("launcher")
            const l = launcher(), how = l.slide.tuning
            l.slide.tuning = { omega: 0.05, zeta: 1 }
            const press = Date.now()
            if (next === "controls") ipc("control-center", "open")
            else ipc("launcher", "close")
            tryVerify(() => !l.visible, 1500, next)
            verify(Date.now() - press > 700, "not before its time")
            l.slide.tuning = how
            rest()
            compare(shell.surfaces.granted, next)
            ipc("control-center", "close")
            rest()
        }
        // reopened, it is not cut off.
        open("launcher")
        ipc("launcher", "close")
        wait(60)
        ipc("launcher", "open")
        wait(1300)
        opened("still there")
    }
    // any order of all of it.
    function test_random_orders_data() { return [1, 2, 3, 4, 5, 6].map(seed => ({ tag: "seed " + seed, seed: seed })) }
    function test_random_orders(d) {
        let r = d.seed * 7919
        const random = n => { r = (r * 48271) % 2147483647; return r % n }
        const l = launcher(), did = []
        let f = null, least = Infinity, since = 0
        // a held pull that never went past 75px.
        const held = () => {
            if (!l.visible) { least = 0; since = Date.now(); return }
            if (f === null || !shell.launcherOpen || l.slide.holder !== "strip") { least = l.visible ? look().width : 0; since = Date.now(); return }
            const width = look().width
            verify(width <= Math.max(widest, least + 1), "held, " + least + " to " + width + ": " + did.join(", "))
            if (Date.now() - since > 700) verify(width <= widest, "still " + width + ": " + did.join(", "))
            least = Math.min(least, width)
        }
        watch_size(true)
        const others = ["launcher close", "notifications open", "control-center open", "notifications close", "control-center close", "send", "launcher open"]
        for (let i = 0; i < 40; i++) {
            let op = others[random(others.length)]
            // mostly what is worth doing now: catch it leaving, and hold on.
            if (f) op = ["up", "move", "hold", "hold", op][random(5)]
            else if (l.visible && !shell.launcherOpen) op = ["pull", "pull", "pull", "launcher open", op][random(5)]
            else if (shell.launcherOpen && l.slide.usable) op = l.query === "" && random(2) ? "type" : others[random(3)]
            else op = ["launcher open", "launcher open", "pull", op][random(4)]
            did.push(op)
            if (op === "type") type("zzzzqqqq")
            else if (op === "send") send()
            else if (op === "pull") { if (at(640, 4) === "edge:top") f = finger(0, 640, 4).to(640, 30 + random(38), 3) }
            else if (op === "up") { f.up(); f = null }
            else if (op === "move") f.to(600 + random(80), 20 + random(48), 3)
            else if (op !== "hold") ipc(...op.split(" "))
            const ms = op === "hold" ? 500 : [0, 60, 210, 260, 450][random(5)]
            did.push(ms)
            for (const end = Date.now() + ms; Date.now() < end;) { held(); wait(4) }
            compare(jumps.join(), "", did.join(", "))
        }
        f?.up()
        watch_size(false)
        for (const name of ["launcher", "notifications", "control-center"]) ipc(name, "close")
        gone("all closed")
        finger(1, 640, 4).to(640, 130).up()
        opened("and it still works")
    }
    // every point, all the way in and out, however it moves.
    function test_sweep_on_its_way_data() { return [{ tag: "pulled", pull: true }, { tag: "by key", pull: false }] }
    function test_sweep_on_its_way(d) {
        const l = launcher(), its = { bar: false, full: false, owner: "launcher", prompt: null, notices: [] }
        const all = (s, what) => {
            let n = 0
            for (let i = 0; i < 60 && Design.Motion.active > 0; i++) { sweep(s, what + " at " + l.slide.position.toFixed(2) + ", " + morph().position.toFixed(2), true); n++; wait(8) }
            verify(n > 3, what + ": seen on its way " + n)
        }
        if (d.pull) {
            const f = finger(0, 640, 4)
            for (const y of [30, 70, 120, 160]) { f.to(640, y, 2); sweep(none, "held at " + y, true) }
            f.up()
        }
        else ipc("launcher", "open")
        wait(16)
        all(its, "coming")
        ipc("launcher", "close")
        wait(60)
        sweep(none, "going", true)
        ipc("launcher", "open")
        all(its, "turned around")
        ipc("launcher", "close")
        wait(60)
        const g = finger(1, 640, 4).to(640, 60)
        for (let i = 0; i < 5; i++) { sweep(none, "caught", true); wait(16) }
        g.to(640, 20).up()
        all(none, "going back in")
        verify(!l.visible)
        open("launcher")
        ipc("control-center", "open")
        tryVerify(() => panel().slide.usable, 1000)
        wait(16)
        sweep({ bar: false, full: false, owner: "controls", prompt: null, notices: [] }, "one over the other", true)
    }
}
