// the launcher's droplet: a pull from the top's middle, in the real shell.qml
// (./ShellCase.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Touch
import Quickshell
import Quickshell.Wayland
import "design" as Design
import "launcher/LauncherLogic.js" as Drops
import "primitives/FrameLogic.js" as Frames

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

    function test_preview_data() { return [{ tag: "strip" }, { tag: "bar" }] }
    function test_preview(d) {
        if (d.tag === "bar") { ipc("bar", "show"); rest() }
        const l = launcher(), w = host(d.tag === "bar" ? "bar" : "edge:top")
        const ended = shell.edgeEndedAt
        let taps = 0
        w.tapped.connect(() => taps++)
        const f = finger(0, 640, 0)
        compare(f.on, d.tag === "bar" ? "bar" : "edge:top")
        wait(100)
        verify(!l.visible)
        tryVerify(() => l.poured && l.visible && look().there > 0 && Drops.dropField(640, 12, l.hang) < 0, 600)
        verify(!l.torn && !takes() && !keys() && !w.following)
        compare(l.slide.pull.samples.length, 0)
        f.up()
        gone("stationary lift")
        compare(taps, 0)
        compare(shell.edgeEndedAt, ended)

        const roll = d.tag === "bar" ? 8 : 4
        const g = finger(1, 640, 4).to(640 + roll, 6, 1)
        wait(60)
        verify(!l.visible, "rolling sideways is not an inward pull")
        tryVerify(() => l.visible && l.slide.position > 0.1 && l.dropX === 640 + roll, 600, "jitter still holds")
        wait(150)
        const was = l.slide.position
        g.to(643, 9, 1)
        tryVerify(() => l.slide.position > was && l.dropX === 643)
        verify(!w.following)
        g.to(660, 60)
        verify(w.following && !l.torn)
        tryVerify(() => Math.abs(l.slide.position - 0.6) < 0.015)
        g.to(660, 130).up()
        opened("drag after hold")
    }
    function test_preview_axis_and_taps() {
        const w = host("edge:top"), l = launcher()
        let taps = 0
        w.tapped.connect(() => taps++)
        finger(0, 640, 4).to(641, 6, 1).up()
        compare(taps, 1)
        wait(260)
        verify(!l.visible)
        const sideways = finger(2, 640, 4).to(652, 4, 1)
        wait(260)
        verify(!l.visible, "12px sideways cancels the pending hold")
        sideways.up()
        const f = finger(1, 640, 4).to(644, 7, 1)
        wait(40)
        verify(!l.visible, "not inward yet")
        f.to(643, 7, 1)
        tryVerify(() => l.visible && w.pulling, 120, "3px inward")
        f.to(652, 7, 1)
        // Deliver the sideways sample before Qt can merge it with the inward one.
        tryVerify(() => !w.pulling, 120, "12px sideways cancels the preview")
        f.to(652, 140).up()
        gone("sideways at 12px")
        const send = (state, y, ms) => touch.send(w, state, 640 - place(w).x, y, 10000 + ms)
        send(EventPoint.Pressed, 4, 0)
        send(EventPoint.Updated, 10, 25)
        tryVerify(() => l.visible && w.pulling, 120)
        send(EventPoint.Released, 10, 30)
        gone("6px in 30ms is no flick")
        compare(taps, 1, "neither preview tapped")
        compare(shell.edgeEndedAt, -Infinity)
    }
    function test_preview_cancel_data() { return [{ tag: "pending" }, { tag: "visible" }] }
    function test_preview_cancel(d) {
        const w = host("edge:top")
        touch.send(w, EventPoint.Pressed, 320, 4, 10000)
        if (d.tag === "visible") tryVerify(() => w.pulling)
        touch.cancel(w)
        wait(260)
        gone("cancelled")
        const f = finger(0, 640, 4)
        if (d.tag === "visible") tryVerify(() => w.pulling)
        const g = finger(1, 700, 4)
        f.up()
        wait(260)
        g.to(700, 130).up()
        gone("second finger")
        const h = finger(2, 640, 4)
        if (d.tag === "visible") tryVerify(() => w.pulling)
        _niri().fullscreen = true
        wait(260)
        h.up()
        gone("strip unmapped")
    }
    function test_preview_keeps_other_owners() {
        for (const owner of ["controls", "center"]) {
            open(owner)
            const f = finger(0, 640, 4)
            wait(260)
            compare(shell.surfaces.wanted, owner)
            f.to(640, 15, 1)
            wait(40)
            compare(shell.surfaces.wanted, owner)
            f.to(640, 16, 1)
            tryVerify(() => shell.surfaces.wanted === "launcher")
            f.to(640, 130).up()
            opened("12px takes over")
            ipc("launcher", "close")
            rest()
        }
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
    function test_apps_first_scan_warms_once() {
        const l = launcher(), entries = DesktopEntries.applications
        let scans = 0
        l.appsChanged.connect(() => scans++)
        try {
            entries.values = []
            wait(20)
            entries.values = [{ id: "first", name: "First" }]
            entries.values = [{ id: "cached", name: "Cached" }]
            tryCompare(l, "appsStale", false)
            compare(scans, 1, "one snapshot of the initial burst")
            entries.values = [{ id: "later", name: "Later" }]
            wait(30)
            const f = finger(0, 640, 4).to(640, 130)
            compare(scans, 1, "no more copies while closed or pulling")
            verify(l.shown.some(r => r.key === "app:cached"))
            f.up()
            compare(scans, 2)
        } finally {
            entries.values = []
        }
    }
    function test_apps_delayed_search_selects_best_match() {
        const l = launcher(), entries = DesktopEntries.applications
        try {
            const old = { id: "foobar", name: "Foobar" }
            entries.values = [old]
            ipc("launcher", "open")
            open("controls")
            entries.values = [old, { id: "foo", name: "Foo" }]
            ipc("launcher", "search", "Foo")
            verify(!l.isOpen && l.requestedQuery === "Foo", "waiting for controls to leave")
            rest()
            compare(l.shown[0].key, "app:foo")
            compare(l.currentIndex, 0, "Enter takes the new best match")
        } finally {
            entries.values = []
        }
    }
    function test_apps_refresh_only_on_commit() {
        const l = launcher(), entries = DesktopEntries.applications
        const app = id => ({ id: id, name: id })
        const has = id => l.shown.some(r => r.key === "app:" + id)
        try {
            entries.values = [app("cached")]
            ipc("launcher", "open")
            verify(keys() && has("cached"), "keyboard open refreshes immediately")
            ipc("launcher", "close")
            rest()

            let scans = 0
            l.appsChanged.connect(() => scans++)
            entries.values = [app("intermediate")]
            const first = finger(0, 640, 4).to(640, 130)
            wait(200)
            verify(l.torn && has("cached") && !l.tappable)
            first.to(640, 40)
            wait(150)
            first.up()
            gone("put back")
            compare(scans, 0)

            const next = finger(1, 640, 4).to(640, 130)
            entries.values = [app("new")]
            entries.values = [app("latest")]
            wait(100)
            compare(scans, 0, "even changes under the finger wait")
            next.up()
            verify(keys() && has("latest") && !has("cached") && !l.appsStale)
            compare(scans, 1)
            l.currentIndex = l.shown.findIndex(r => r.key === "app:latest")
            entries.values = [app("first"), app("latest")]
            verify(has("first"), "still refreshes while open")
            compare(l.shown[l.currentIndex].key, "app:latest")
        } finally {
            entries.values = []
        }
    }
    function test_apps_change_during_refresh() {
        const l = launcher(), entries = DesktopEntries.applications
        try {
            Quickshell.captures = false
            backdrop().live = false
            const f = finger(0, 640, 4).to(640, 130)
            entries.values = [{ id: "old", name: "old", get noDisplay() {
                entries.values = [{ id: "new", name: "new" }]
                return false
            } }]
            wait(30)
            compare(l.apps.length, 0, "the first scan also waits under a finger")
            f.up()
            verify(keys() && !l.slide.revealed, "committed before capture")
            compare(l.apps[0].id, "new")
        } finally {
            entries.values = []
        }
    }
    // opening, closing and typing only read what was folded as the apps changed.
    function test_apps_fold_once_per_list() {
        const l = launcher(), entries = DesktopEntries.applications
        const has = id => l.shown.some(r => r.key === "app:" + id)
        let folds = 0, lists = 0
        const fold = () => folds++, list = () => lists++
        try {
            entries.values = [{ id: "one", name: "One" }]
            ipc("launcher", "open")
            rest()
            verify(has("one"))
            l.catalogChanged.connect(fold)
            l.rowsChanged.connect(list)
            ipc("launcher", "close")
            rest()
            ipc("launcher", "open")
            rest()
            compare(lists, 0, "the same rows, not computed again")
            l.query = "on"
            compare(lists, 1)
            compare(folds, 0)
            entries.values = [{ id: "two", name: "Only" }]
            compare(folds, 1)
            verify(has("two") && !has("one"), "none of the old list")
            l.query = ""
            verify(has("two") && !has("one"))
        } finally {
            l.catalogChanged.disconnect(fold)
            l.rowsChanged.disconnect(list)
            ipc("launcher", "close")
            rest()
            entries.values = []
        }
    }
    // the release moves first: it folds nothing, and what is left is one app's.
    function test_apps_changed_under_a_pull_fold_after_it() {
        const l = launcher(), entries = DesktopEntries.applications
        const unfolded = () => l.catalog.apps.filter(e => e.fields === null).length
        const apps = []
        for (let i = 0; i < 50; i++) apps.push({ id: "app" + i, name: "Example " + i % 40, keywords: ["word", "k" + i] })
        const change = (i, keyword) => { apps[i] = Object.assign({}, apps[i], { keywords: ["word", keyword] }); entries.values = apps.slice() }
        try {
            entries.values = apps.slice()
            ipc("launcher", "open")
            rest()
            compare(unfolded(), 0, "folded once it is home")
            ipc("launcher", "close")
            rest()
            for (const typed of [false, true]) {
                const f = finger(0, 640, 4).to(640, 130)
                change(7, "news" + typed)
                f.up()
                verify(l.typing && !l.appsStale)
                compare(unfolded(), 1, "only the one that changed, and not yet")
                if (typed) {
                    l.query = "newstrue"
                    compare(l.shown.map(r => r.key).join(), "app:app7")
                    l.query = "example 1"
                    compare(JSON.stringify(l.shown), JSON.stringify(Drops.results({ query: l.query, scope: { kind: "root" }, apps: apps, commands: Drops.commands.slice(), providers: {} })))
                }
                rest()
                compare(unfolded(), 0)
                ipc("launcher", "close")
                rest()
            }
        } finally {
            ipc("launcher", "close")
            rest()
            entries.values = []
        }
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
    Touch { id: touch }
    function test_flick() {
        for (const steps of [2, 3, 5]) {
            // rendering the first frame can turn QtTest's immediate up into a real hold.
            compare(at(640, 4), "edge:top")
            const w = host("edge:top")
            const send = (state, y, ms) => touch.send(w, state, 640 - place(w).x, y, 10000 + ms)
            send(EventPoint.Pressed, 4, 0)
            for (let i = 1; i <= steps; i++) {
                wait(16)
                send(EventPoint.Updated, Math.round(4 + 66 * i / steps), 16 * i)
            }
            send(EventPoint.Released, 70, 16 * steps + 1)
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
    // ── past where it tears off it stretches (docs/MOTION-MATERIAL.md)
    function test_it_stretches_data() {
        const out = []
        for (const on of ["strip", "bar"]) for (const [y, hang] of [[100, 0], [150, 30.9], [250, 57.7], [400, 78.1]]) out.push({ tag: on + ", " + y, on: on, y: y, hang: hang })
        return out
    }
    function test_it_stretches(d) {
        if (d.on === "bar") {
            ipc("bar", "show")
            rest()
        }
        const l = launcher(), f = finger(0, 640, 4).to(640, d.y, 20)
        tryVerify(() => l.torn && morph().settled && morph().position === 1, 2500)
        fuzzyCompare(look().y - homeY, d.hang, 0.3)
        f.to(640, 90)
        tryVerify(() => Math.abs(l.slide.position * 100 - 90) < 0.5, 1500, "and back 1:1")
        fuzzyCompare(look().y - homeY, Drops.dropFloat(l.slide.position), 0.01)
        // held still: no throw.
        wait(200)
        f.up()
        opened("torn, it opens")
    }
    // the top of the panel where it tore off (droplet.ts dropPlace).
    readonly property real homeY: 54
    function test_far_sideways() {
        const l = launcher(), f = finger(0, 640, 4).to(640, 90)
        for (const [x, want] of [[900, 900], [1200, 1031.3], [80, 248.7]]) {
            f.to(x, 90, 20)
            wait(50)
            fuzzyCompare(l.dropX, want, 0.3, "the finger at " + x)
        }
        f.to(640, 60).up()
        gone("let go")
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
        wait(50)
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
        let tapped = 0
        for (let k = 0; k < 12; k++) {
            finger(0, 640, 4).to(640, 70, 3).up()
            wait(16 * k)
            const r = row(i => i.height > 20)
            if (morph().position < 0.9 && r) {
                const p = middle(r), c = l.card, stack = l.contentItem.children.find(i => "maxHeight" in i)
                if (p.x > stack.x + c.x && p.x < stack.x + c.x + c.width && p.y > stack.y + c.y && p.y < stack.y + c.y + c.height) {
                    tapped++
                    const m = morph().position
                    tap(p.x, p.y)
                    verify(shell.launcherOpen && l.trail.length === 1 && Quickshell.launched.length === 0, "ran at " + m)
                }
            }
            ipc("launcher", "close")
            rest()
        }
        verify(tapped > 2, "tapped " + tapped)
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
        const l = launcher(), stack = l.contentItem.children.find(i => "maxHeight" in i)
        const glass = find(stack, i => "shapes" in i && "backdrop" in i)
        return { x: stack.x + l.card.x, y: stack.y + l.card.y, width: l.card.width, height: l.card.height, there: glass.progress * glass.opacity }
    }
    // ── niri draws the glass: nothing is captured, or waited for.
    function test_niri_draws_it_data() { return [{ tag: "pulled" }, { tag: "asked for" }] }
    function test_niri_draws_it(d) {
        Quickshell.captures = false
        Quickshell.glass = true
        try {
            const l = launcher()
            const glass = find(l.contentItem, i => "byNiri" in i)
            const capture = find(l.contentItem, i => "copyBounds" in i)
            const niri = find(glass, i => String(i.source ?? "").endsWith("NiriGlass.qml")).item.glass
            const same = (what) => {
                verify(!capture.mapped, what + ": never captures")
                compare(glass.count, 0, what + ": not drawn here too")
                compare(niri.values.length, 112, what)
                compare(niri.values[16 * 4 + 2], l.hang ? 1 : 0, what + ": the drop goes with its neck")
                fuzzyCompare(niri.values[18], l.card.width, 0.01, what)
                fuzzyCompare(niri.values[19], l.card.height, 0.01, what)
            }
            if (d.tag === "pulled") {
                const f = finger(0, 640, 4).to(640, 70)
                tryVerify(() => l.visible && l.hang !== null)
                verify(l.sees, "see-through without a capture")
                same("hanging")
                f.to(640, 110, 4)
                verify(l.torn && l.pouring, "waits for no capture")
                f.up()
                // as a frame has it: between two, some has moved on already.
                let parting = 0, frames = 0
                const check = () => {
                    if (!l.poured) return
                    frames++
                    same("growing")
                    if (l.hang && l.hang.tear > 0) parting++
                }
                l.contentItem.Window.window.frameSwapped.connect(check)
                tryVerify(() => !l.poured)
                l.contentItem.Window.window.frameSwapped.disconnect(check)
                verify(frames > 5, frames + " frames")
                verify(parting > 0)
            } else {
                ipc("launcher", "open")
                tryVerify(() => l.visible)
                verify(l.revealed, "waits for no capture")
            }
            opened(d.tag)
            same("open")
            compare(niri.values[16 * 4 + 2], 0)
            ipc("launcher", "close")
            gone("closed")
        } finally {
            Quickshell.glass = false
        }
    }
    function lens() {
        const glass = find(launcher().contentItem, i => "byNiri" in i)
        return { glass: glass, niri: find(glass, i => String(i.source ?? "").endsWith("NiriGlass.qml")).item.glass }
    }
    // ── niri stops drawing it: it goes on here at once, seen, and the keys with it.
    function test_niri_stops_drawing_data() { return [{ tag: "open" }, { tag: "tearing off" }, { tag: "frozen", frozen: true }] }
    function test_niri_stops_drawing(d) {
        Quickshell.captures = false
        Quickshell.glass = true
        backdrop().live = !d.frozen
        try {
            const l = launcher(), glass = lens().glass
            let f = null
            if (d.tag === "tearing off") {
                f = finger(0, 640, 4).to(640, 145, 15)
                tryVerify(() => l.torn && l.hang === null)
            } else {
                ipc("launcher", "open")
                rest()
            }
            const was = morph().position
            Quickshell.glass = false
            for (let i = 0; i < 20; i++) {
                verify(glass.parent.opacity === 1 && glass.count === 1 && glass.opacity > 0.99, "drawn here at once")
                verify(!l.poured || morph().position >= was - 0.05, "no drop again")
                wait(8)
            }
            backdrop().landed = true
            wait(20)
            compare(glass.backdrop === null, d.frozen === true || backdrop().texture === null, "a frozen capture has the glass in it")
            f?.up()
            opened("still usable")
            ipc("launcher", "close")
            gone("closed")
        } finally {
            Quickshell.glass = false
        }
    }
    // ── keys before anything of it was on screen: text is kept, nothing runs.
    function test_keys_before_it_is_seen_data() { return [{ tag: "niri", glass: true }, { tag: "capture", glass: false }] }
    function test_keys_before_it_is_seen(d) {
        Quickshell.captures = true
        Quickshell.glass = d.glass
        try {
            const l = launcher(), field = find(l.contentItem, i => "activateCurrent" in i)
            ipc("launcher", "open")
            const enter = l.shown.findIndex(r => r.action.kind === "enter")
            verify(enter >= 0 && l.shownInPlace === 0)
            l.currentIndex = enter
            field.activateCurrent()
            compare(l.trail.length, 1, "nothing runs unseen")
            field.insert(0, "wi")
            compare(l.query, "wi", "but what is typed is kept")
            tryVerify(() => l.drawn, 500)
            verify(l.shownInPlace > 0)
            compare(l.query, "wi")
            l.query = ""
            l.currentIndex = l.shown.findIndex(r => r.action.kind === "enter")
            field.activateCurrent()
            compare(l.trail.length, 2, "now it does")
            ipc("launcher", "close")
            rest()
        } finally {
            Quickshell.glass = false
        }
    }
    // ── what niri takes is made once a frame, and not at all for one that takes none.
    SignalSpy { id: animated; signalName: "afterAnimating" }
    function test_a_pull_packs_once_a_frame_data() { return [{ tag: "niri", glass: true }, { tag: "without", glass: false }] }
    function test_a_pull_packs_once_a_frame(d) {
        Quickshell.glass = d.glass
        try {
            const l = launcher(), niri = lens().niri
            animated.target = l
            wait(40)
            animated.clear()
            const sets = niri.sets
            finger(0, 640, 4).to(640, 70, 8).up()
            const made = niri.sets - sets
            if (d.glass) verify(made > 0 && made <= animated.count, made + " in " + animated.count + " frames")
            else compare(made, 0)
            rest()
        } finally {
            Quickshell.glass = false
        }
    }
    // ── it is the drop: where that tore off, there it stays.
    function test_it_stays_where_it_tore_off_data() { return [{ tag: "left", x: 340 }, { tag: "middle", x: 640 }, { tag: "right", x: 940 }] }
    function test_it_stays_where_it_tore_off(d) {
        const f = finger(0, d.x, 4).to(d.x, 90)
        wait(150)
        const l = launcher()
        verify(!l.torn)
        f.to(d.x, 104, 4)
        verify(l.torn)
        const top = look().y
        f.up()
        const off = () => { const k = look(); return Math.abs(k.x + k.width / 2 - d.x) }
        let worst = 0, high = Infinity, low = 0
        while (l.poured) {
            worst = Math.max(worst, off())
            high = Math.min(high, look().y)
            low = Math.max(low, look().y)
            wait(4)
        }
        opened("open")
        verify(worst < 2 && off() < 1, "its middle strayed by " + worst)
        verify(Math.abs(look().y - 54) < 1 && high > 54 - 12 && low < 54 + 12, "its top went " + top + ", " + high + " to " + low)
        const at = look()
        type("zzzzqqqq")
        verify(look().height < at.height - 200)
        compare(look().x, at.x)
        compare(look().y, at.y, "grown and shrunk down")
        type("")
        compare(JSON.stringify(look()), JSON.stringify(at))
        ipc("launcher", "close")
        wait(30)
        verify(l.visible && off() < 1, "and there it leaves")
        rest()
        ipc("launcher", "open")
        opened("by key")
        compare(look().x, 410, "asked for by name, it is in the middle")
    }
    function glass() { return find(launcher().contentItem, i => "shapes" in i && "backdrop" in i) }
    function test_one_card_data() { return [{ tag: "pulled" }, { tag: "by key" }, { tag: "by its icon" }] }
    function test_one_card(d) {
        if (d.tag === "pulled") finger(0, 640, 4).to(640, 130).up()
        else if (d.tag === "by key") ipc("launcher", "open")
        else shell.openLauncher({ x: 8, y: 0, width: 32, height: 32 })
        opened(d.tag)
        const g = glass(), l = launcher()
        for (const query of ["", "zzzzqqqq"]) {
            type(query)
            compare(g.shapes.length, 1)
            const s = g.shapes[0]
            compare(JSON.stringify([s.x, s.y, s.width, s.height]), JSON.stringify([0, 0, l.card.width, l.card.height]))
            compare(s.metrics.topLeft, s.metrics.bottomRight)
            // the drop's glass over its whole height, and its light.
            compare(JSON.stringify([g.tint.attached.top, g.tint.overscan, g.tint.startVeil, g.tint.endVeil]), JSON.stringify([l.card.height, 0, 1, Drops.dropClear]))
            verify(g.spec.edgeLight > 0)
        }
    }
    // ── dismissed, it is gone, and the next pull is another one.
    function test_the_exit_is_quick_data() {
        const out = []
        for (const from of ["pull", "key", "icon"]) for (const how of ["outside", "escape", "toggle", "launch"]) out.push({ tag: from + ", " + how, from: from, how: how })
        return out
    }
    function test_the_exit_is_quick(d) {
        const l = launcher()
        let start = Date.now(), came = 0
        if (d.from === "pull") { const f = finger(0, 640, 4).to(640, 130); start = Date.now(); f.up() }
        else if (d.from === "key") ipc("launcher", "open")
        else shell.openLauncher({ x: 8, y: 0, width: 32, height: 32 })
        tryVerify(() => l.visible && l.arrived, 1000)
        came = Date.now() - start
        opened("open")
        start = Date.now()
        if (d.how === "outside") tap(100, 700)
        else if (d.how === "escape") l.back()
        else if (d.how === "toggle") ipc("launcher", "toggle")
        else l.activate({ key: "x", action: { kind: "exec", steps: [["true"]] } })
        let faint = 0
        while (l.visible && Date.now() - start < 2000) {
            if (!faint && look().there < 0.05) faint = Date.now() - start
            wait(1)
        }
        const left = Date.now() - start
        console.info("exit:", d.tag, "arrived after", came, "ms, 5% left after", faint || left, "ms, unmapped after", left)
        verify((faint || left) < 120, "5% left after " + faint)
        verify(left < 220, "unmapped after " + left)
        rest()
    }
    function test_a_pull_after_a_dismissal_data() {
        const out = []
        for (const from of ["pull", "key"]) for (const ms of [0, 50, 150, 400]) out.push({ tag: from + " " + ms, from: from, ms: ms })
        return out
    }
    function test_a_pull_after_a_dismissal(d) {
        const l = launcher()
        if (d.from === "pull") finger(0, 500, 4).to(500, 130).up()
        else ipc("launcher", "open")
        rest()
        const all = l.shown.length, full = l.card.height
        type("zzzzqqqq")
        compare(l.shown.length, 0)
        tap(100, 700)
        verify(!shell.launcherOpen)
        wait(d.ms)
        const f = finger(1, 700, 4)
        let widest = 0, deepest = 0
        const note = () => { if (shell.launcherOpen && l.visible) { const k = look(); widest = Math.max(widest, k.width); deepest = Math.max(deepest, k.y + k.height) } }
        l.slide.positionChanged.connect(note)
        f.to(700, 24, 3)
        const asked = Date.now()
        tryVerify(() => shell.launcherOpen && l.visible && l.slide.position > 0, 1000)
        verify(Date.now() - asked < 60, "it comes at once, not after " + (Date.now() - asked))
        f.to(700, 44, 3)
        for (const end = Date.now() + 300; Date.now() < end;) { note(); wait(4) }
        l.slide.positionChanged.disconnect(note)
        verify(l.poured && !l.torn && l.slide.holder === "strip", "a drop, held")
        verify(widest > 0 && widest <= 104 && deepest < 110, "nothing but a drop: " + widest + ", down to " + deepest)
        verify(Math.abs(l.slide.position * 100 - 44) < 1.5 && Math.abs(look().x + look().width / 2 - 700) < 2, "under the finger")
        compare(l.query, "")
        compare(l.shown.length, all)
        f.to(700, 140).up()
        opened("and it opens")
        compare(l.card.height, full)
        verify(Math.abs(look().x + look().width / 2 - 700) < 1, "around it")
    }
    // dismissed while it still grows, it fades from what it is.
    function test_dismissed_mid_morph() {
        for (const ms of [0, 40, 120, 250]) {
            const l = launcher(), f = finger(0, 640, 4).to(640, 70, 3).up()
            wait(ms)
            const was = look()
            ipc("launcher", "close")
            const now = look()
            for (const k of ["x", "y", "width", "height", "there"]) verify(Math.abs(now[k] - was[k]) < 0.5, ms + ", " + k + " jumped: " + was[k] + " to " + now[k])
            const start = Date.now()
            tryVerify(() => !l.visible, 1000)
            verify(Date.now() - start < 220, "gone after " + (Date.now() - start))
            rest()
        }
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
        const came = Date.now() - press
        tryVerify(() => !l.visible, 1500)
        console.info("exit: the controls map after", came, "ms, the launcher has gone after", Date.now() - press)
        verify(came < 300, came + "ms")
        rest()
        verify(shell.controlCenterOpen && panel().visible)
        sweep({ bar: false, full: false, owner: "controls", prompt: null, notices: [] }, "the controls'", true)
        // and back, with the launcher asked for while it is still leaving.
        ipc("control-center", "close")
        rest()
        open("launcher")
        ipc("control-center", "open")
        tryVerify(() => panel().visible, 1000)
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
    // a drop on its way back in is no place for one asked for by name.
    function test_opened_by_name_as_a_drop_goes_back_in_data() { return [{ tag: "by key" }, { tag: "by its icon" }] }
    function test_opened_by_name_as_a_drop_goes_back_in(d) {
        const l = launcher(), icon = { x: 8, y: 0, width: 32, height: 32 }
        const f = finger(0, 900, 4).to(900, 60)
        wait(150)
        f.up()
        verify(l.visible && l.dropped && !shell.launcherOpen, "going back in")
        if (d.tag === "by key") ipc("launcher", "open")
        else shell.openLauncher(icon)
        verify(l.visible && !l.dropped, "at once, and another one")
        compare(l.trigger !== null, d.tag === "by its icon")
        opened(d.tag)
        compare(look().x, d.tag === "by key" ? 410 : 8)
        compare(glass().tint.overscan, 0)
    }
    // out of the icon and back: it only clears on its way in, only darkens on
    // its way out, and never in a step.
    function test_the_icons_darkness_does_not_jump() {
        const l = launcher(), g = glass()
        let seen = []
        const note = () => seen.push({ end: g.tint.endVeil, there: g.opacity, at: l.grown })
        const steady = (way, what) => {
            verify(seen.length > 4, what + ": " + seen.length)
            for (let i = 1; i < seen.length; i++) {
                const a = seen[i - 1], c = seen[i], by = Math.abs(c.at - a.at)
                verify(way * (a.end - c.end) >= -1e-6 && way * (c.there - a.there) >= -1e-6, what + " turned: " + JSON.stringify([a, c]))
                verify(Math.abs(c.end - a.end) <= by + 1e-6, what + " jumped: " + JSON.stringify([a, c]))
            }
        }
        shell.openLauncher({ x: 8, y: 0, width: 32, height: 32 })
        l.slide.positionChanged.connect(note)
        rest()
        steady(1, "in")
        seen = []
        ipc("launcher", "close")
        tryVerify(() => l.slide.position < 0.02, 1000)
        l.slide.positionChanged.disconnect(note)
        steady(-1, "out")
        rest()
    }
    // its window goes and comes back: with frozen glass, only once what was
    // there has left the screen.
    function test_opened_by_key_as_a_pulled_one_fades_data() { return [{ tag: "live", live: true }, { tag: "frozen", live: false }] }
    function test_opened_by_key_as_a_pulled_one_fades(d) {
        const l = launcher()
        finger(0, 900, 4).to(900, 130).up()
        opened("pulled")
        let left = 0, came = 0
        const note = () => { if (!l.visible) left = Date.now(); else came = Date.now() }
        Design.Compositor.liveCapture = d.live
        ipc("launcher", "close")
        wait(30)
        const fading = l.visible
        l.visibleChanged.connect(note)
        ipc("launcher", "open")
        tryVerify(() => came > 0, 1500)
        l.visibleChanged.disconnect(note)
        Design.Compositor.liveCapture = true
        verify(fading && left > 0)
        verify(d.live ? came - left < 20 : came - left > 150, "back after " + (came - left))
        opened("by key")
        compare(look().x, 410)
    }
    // its foot trails it: the glass has room for both.
    function test_pulled_sideways_it_is_not_cut_off() {
        const l = launcher(), g = glass()
        const spare = () => {
            const h = l.hang, at = g.mapToItem(null, 0, 0).x + g.spill, end = at + g.width - g.spill * 2
            let least = Infinity
            for (let y = 1; y < 60; y++) least = Math.min(least, Drops.dropField(at, y, h), Drops.dropField(end, y, h))
            return least
        }
        const f = finger(0, 640, 4).to(640, 50)
        wait(400)
        verify(spare() > 0.5, "hanging straight: " + spare())
        verify(Math.abs(g.width - g.spill * 2 - 224) < 1, "and no wider than it was: " + g.width)
        for (const x of [740, 600]) {
            let least = Infinity, trail = 0
            for (let i = 0; i < 4; i++) {
                f.to(f.x + (x - f.x) / (4 - i), 50, 1)
                least = Math.min(least, spare())
                trail = Math.max(trail, Math.abs(l.hang.x - l.hang.root))
            }
            verify(trail > 40, "the foot trails: " + trail)
            verify(least > 0.5, "cut off toward " + x + ": " + least)
            wait(300)
        }
        f.to(640, 10).up()
        gone("put back")
    }
    // ── a pull while the launcher is still leaving and another one is on its way.
    // a drop is 102px wide.
    readonly property int widest: 104
    function pulled_on_its_way_out() {
        const l = launcher()
        verify(!shell.launcherOpen)
        const f = finger(0, 640, 4).to(640, 44, 3)
        compare(f.on, "edge:top")
        let grown = 0
        for (const end = Date.now() + 1000; Date.now() < end;) {
            if (l.visible) grown = Math.max(grown, look().width)
            wait(4)
        }
        verify(shell.launcherOpen && l.visible && l.slide.holder === "strip")
        verify(grown <= widest, "wider than the drop: " + grown)
        verify(l.poured && !l.torn, "a drop")
        verify(Math.abs(l.slide.position * 100 - 44) < 1.5 && Math.abs(l.dropX - 640) < 1, "under the finger")
        f.to(640, 140).up()
        opened("and it opens")
    }
    function test_a_pull_during_the_overlap_data() {
        const out = []
        for (const owner of ["center", "controls"]) for (const ms of [0, 60, 120, 220]) out.push({ tag: owner + " " + ms, owner: owner, ms: ms })
        return out
    }
    function test_a_pull_during_the_overlap(d) {
        open("launcher")
        ipc(d.owner === "center" ? "notifications" : "control-center", "open")
        wait(d.ms)
        pulled_on_its_way_out()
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
        pulled_on_its_way_out()
    }
    // let go before its turn: it opens, from wherever it is.
    function test_let_go_during_the_overlap() {
        for (const depth of [70, 40]) {
            open("launcher")
            ipc("notifications", "open")
            wait(60)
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
    // asked for again on its way out.
    function test_turned_around_it_keeps_its_size_data() { return [0, 50, 100].map(ms => ({ tag: ms + "ms", ms: ms })) }
    function test_turned_around_it_keeps_its_size(d) {
        open("launcher")
        const l = launcher(), full = l.card.height
        type("zzzzqqqq")
        verify(l.shown.length === 0 && l.card.height < full - 200)
        rest()
        ipc("launcher", "close")
        // Advance only the exit spring, before yielding to Qt. A late frame
        // could otherwise unmap the launcher before the reopen request.
        const slide = l.slide, k = slide.tuning
        compare(slide.target, 0)
        for (let ms = 0; ms < d.ms; ms += 10) {
            const next = Frames.springStep({ x: slide.position, v: slide.velocity }, slide.target, k.omega, k.zeta, 0.010)
            slide.position = next.x
            slide.velocity = next.v
        }
        verify(l.visible && !slide.settled && slide.position > 0)
        if (d.ms > 0) verify(slide.position < 1 && slide.velocity < 0)
        const was = look()
        let caught = null
        const note = () => { if (caught === null && shell.launcherOpen) caught = look() }
        l.queryChanged.connect(note)
        watch_size(true)
        ipc("launcher", "open")
        l.queryChanged.disconnect(note)
        verify(caught !== null)
        verify(caught.height <= was.height + 1, "at once: " + was.height + " to " + caught.height)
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
