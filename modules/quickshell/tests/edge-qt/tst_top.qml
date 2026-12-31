// the top edge: the control center and the bar under the finger, offscreen,
// with synthetic touches on the strips, the bar and the panel. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import "design" as Design
import "primitives/FrameLogic.js" as Logic
import "controlcenter/GridLogic.js" as Grid

TestCase {
    id: test
    name: "top"
    when: windowShown
    width: 100
    height: 100
    visible: true

    property var strip: null
    property var corner: null
    property var panel: null
    property var bar: null
    property var registry: null
    property bool wanted: false
    property bool settling: false
    property bool barVisible: false
    property real endedAt: -Infinity
    // the next set() must not change what is on screen.
    property bool probing: false

    Component { id: stripType; EdgeStrips {} }
    Component { id: panelType; ControlCenter {} }
    Component { id: barType; Bar {} }
    Component { id: registryType; Registry {} }

    // the shell, without its settling, or with `settling` until grant().
    function set(open) {
        if (probing) {
            probing = false
            same(() => set(open), "caught")
            return
        }
        wanted = open
        strip.opened = open
        bar.controlsOpened = open
        if (!open || !settling) panel.isOpen = open
        if (!open) { strip.take(); bar.controlsPull.take() }
    }
    function grant() { panel.isOpen = wanted }
    function showBar(open) { barVisible = open; bar.barVisible = open; corner.opened = open }
    function lifted() { endedAt = Date.now() }
    // lisgd's report, as shell.qml edgeFallback.
    function report(zone) {
        const following = strip.following || corner.following || bar.following || panel.following
        const to = Logic.edgeFallback(following, endedAt, zone === "topRight" && wanted, Date.now())
        if (to === "open") { if (zone === "topRight") set(true); else showBar(!barVisible) }
        return to
    }
    function init() {
        const screen = Qt.application.screens[0]
        const output = { name: "eDP-1", width: 1280, height: 800 }
        wanted = settling = barVisible = false
        endedAt = -Infinity
        Quickshell.launched = []
        registry = registryType.createObject(test)
        panel = panelType.createObject(null, { screen: screen, registry: registry })
        bar = barType.createObject(null, { screen: screen, controls: panel.slide })
        strip = stripType.createObject(null, { screen: screen, zone: "topRight", surface: panel.slide, owner: "controls" })
        corner = stripType.createObject(null, { screen: screen, zone: "topLeft", surface: bar.slide, owner: "bar" })
        strip.requested.connect(set)
        corner.requested.connect(open => bar.pulled = open)
        corner.finished.connect(to => { if (to === "open") showBar(true); bar.pulled = false })
        bar.controlsRequested.connect(set)
        bar.closeRequested.connect(() => showBar(false))
        panel.closeRequested.connect(() => set(false))
        for (const w of [strip, corner, bar, panel]) w.ended.connect(lifted)
        waitForRendering(strip.contentItem)
    }
    function cleanup() {
        for (const w of [strip, corner, bar, panel]) w.destroy()
        registry.destroy()
        wait(20)
        compare(Design.Motion.active, 0)
    }
    function backdrop(window) {
        const all = window.contentItem.children
        for (let i = 0; i < all.length; i++) if ("mipmap" in all[i]) return all[i]
        return null
    }
    // the item under `item` for which `is` holds.
    function find(item, is) {
        if (is(item)) return item
        for (let i = 0; i < item.children.length; i++) {
            const got = find(item.children[i], is)
            if (got) return got
        }
        return null
    }
    function hasInput(window) {
        return window.wlr_keyboardFocus !== WlrKeyboardFocus.None || (window.mask.item !== null && window.mask.item.width > 0)
    }
    // the control center's window has room beside the panel.
    function at(window) { return window.ground ?? window.contentItem }
    // finger `id` down `window` from y to y, in 16ms steps.
    function drag(t, id, window, x, from, to, steps) {
        for (let i = 1; i <= steps; i++) {
            wait(16)
            t.move(id, at(window), x, from + (to - from) * i / steps).commit()
        }
    }
    function down(t, id, window, x, y) { t.press(id, at(window), x, y).commit() }
    function up(t, id, window, x, y) { t.release(id, at(window), x, y).commit() }
    function open() {
        set(true)
        backdrop(panel).landed = true
        tryVerify(() => panel.slide.still && panel.slide.position === 1)
        wait(40)
    }
    function openBar() {
        showBar(true)
        backdrop(bar).landed = true
        tryVerify(() => bar.slide.settled && bar.slide.position === 1)
        wait(40)
    }
    // the grid's lower edge, in the window.
    function edge() { return panel.restBottom + panel.slideY }

    function test_pull_opens() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 200, 10)
        verify(wanted)
        verify(panel.mapped)
        verify(!hasInput(panel), "not under the finger")
        backdrop(panel).landed = true
        drag(t, 0, strip, 100, 200, 240, 4)
        wait(300)
        verify(Math.abs(edge() - 240) < 1.5, "the tiles' edge is under the finger: " + edge())
        drag(t, 0, strip, 100, 240, 180, 4)
        // qt hands touch moves over once a frame.
        wait(30)
        verify(Math.abs(edge() - 180) < 1.5, "both ways: " + edge())
        drag(t, 0, strip, 100, 180, 260, 4)
        up(t, 0, strip, 100, 260)
        verify(wanted)
        verify(hasInput(panel))
        tryVerify(() => panel.slide.settled)
        compare(panel.slideY + 0, 0)
    }
    function test_a_quarter_of_the_top() {
        compare(strip.width, strip.screen.width / 4)
        compare(strip.height, 8)
        compare(corner.width, strip.width)
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 6, 2)
        for (let x = 100; x > 20; x -= 10) { wait(16); t.move(0, strip.contentItem, x, 8).commit() }
        verify(!wanted, "along the edge")
        up(t, 0, strip, 20, 8)
    }
    function test_abandoned() {
        const t = touchEvent(strip.contentItem)
        let held = false
        const watch = () => { held = held || hasInput(panel) }
        panel.wlr_keyboardFocusChanged.connect(watch)
        panel.mask.itemChanged.connect(watch)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 60, 20)
        backdrop(panel).landed = true
        wait(100)
        up(t, 0, strip, 100, 60)
        verify(!wanted)
        tryVerify(() => !panel.visible)
        verify(!held, "never, not even in between")
    }
    function test_past_open_it_resists() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        backdrop(panel).landed = true
        drag(t, 0, strip, 100, 4, 780, 20)
        wait(200)
        const at = edge()
        verify(at > panel.restBottom + 20 && at < 780 - 100, "between home and the finger: " + at)
        up(t, 0, strip, 100, 780)
        tryVerify(() => panel.slide.settled)
        compare(panel.slide.position, 1)
    }
    // ── opened and closed without a finger
    readonly property var there: panel ? panel.slide.there : null
    // the panel as it is drawn (primitives/Arriving.qml).
    function whole() { return find(panel.contentItem, i => "shown" in i && "edge" in i) }
    // what is on screen now, and `do_` changes none of it.
    function look() { const w = whole(); return [w.y, w.opacity, w.scale, w.shown] }
    function same(do_, what) {
        const was = look()
        do_()
        const is = look()
        for (let i = 0; i < was.length; i++) verify(Math.abs(is[i] - was[i]) < 0.001, what + ": " + was + " to " + is)
    }
    function until(at, way) { tryVerify(() => way > 0 ? there.position >= at : there.position <= at, 1000) }
    function test_a_tap_opens_and_closes_close_by() {
        const near = Design.Theme.t.layerNear
        const w = whole(), seen = []
        // between frames: a binding of one move may run before the next one's.
        const watch = () => { while (!panel.slide.still && panel.visible) { wait(4); if (panel.visible) seen.push(look()) } }
        set(true)
        compare(look()[1], 0, "nothing drawn before the capture")
        backdrop(panel).landed = true
        verify(!hasInput(panel), "nor touched")
        tryVerify(() => hasInput(panel), 200)
        verify(there.position < 0.9, "but input doesn't wait for all of it")
        watch()
        verify(seen.length > 4, "in steps: " + seen.length)
        // one progress: each is the same line of `shown`.
        const line = () => {
            for (const [y, o, s, p] of seen) {
                verify(Math.abs(y + (1 - p) * near) < 0.01 && Math.abs(o - p) < 0.001, "one progress: " + [y, o, s, p])
                verify(Math.abs(s - (Design.Theme.t.layerScale + (1 - Design.Theme.t.layerScale) * p)) < 0.001)
            }
        }
        line()
        for (let i = 1; i < seen.length; i++) verify(seen[i][3] >= seen[i - 1][3])
        verify(w.scale === 1 && w.opacity === 1 && !w.layer.enabled, "nothing of it left at rest")
        seen.length = 0
        set(false)
        verify(panel.visible, "the exit plays")
        verify(!hasInput(panel), "without taking input")
        watch()
        verify(!panel.visible)
        line()
    }
    function test_a_tap_lands_while_it_arrives() {
        set(true)
        backdrop(panel).landed = true
        tryVerify(() => hasInput(panel), 200)
        verify(there.position < 0.8)
        // on the wi-fi disc as it is drawn.
        const p = whole().mapToItem(panel.ground, 64, 58)
        tap(panel, p.x, p.y)
        compare(registry.calls.length, 1)
    }
    function test_turning_around_never_jumps_data() { return [0.2, 0.5, 0.8].map(at => ({ tag: at, at: at })) }
    function test_turning_around_never_jumps(d) {
        set(true)
        backdrop(panel).landed = true
        until(d.at, 1)
        same(() => set(false), "closed on its way in")
        until(d.at * 0.9, -1)
        same(() => set(true), "and back")
        tryVerify(() => panel.slide.still && there.position === 1)
        same(() => set(false), "closed")
        until(d.at, -1)
        same(() => set(true), "opened on its way out")
        // a key turns it around too.
        panel.keyed = true
        same(() => set(false), "by a key, moving")
        same(() => set(true), "again")
        tryVerify(() => panel.slide.still && there.position === 1)
    }
    function test_a_key_does_not_wait() {
        panel.keyed = true
        set(true)
        verify(!panel.slide.revealed)
        backdrop(panel).landed = true
        verify(panel.slide.still && look()[1] === 1 && look()[0] === 0)
        set(false)
        verify(!panel.visible)
        // so does Escape, however it was opened.
        panel.keyed = false
        open()
        panel.escaped()
        verify(!wanted && !panel.visible)
        set(true)
        backdrop(panel).landed = true
        verify(there.position < 0.5, "only that once")
    }
    function test_a_pull_catches_it_leaving_data() { return [0.7, 0.4, 0.1].map(at => ({ tag: at, at: at })) }
    function test_a_pull_catches_it_leaving(d) {
        open()
        set(false)
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        until(d.at, -1)
        probing = true
        t.move(0, strip.contentItem, 100, 20).commit()
        tryVerify(() => wanted, 100)
        verify(!probing)
        let last = look()
        for (let y = 24; y <= 120; y += 8) {
            wait(16)
            t.move(0, strip.contentItem, 100, y).commit()
            const now = look()
            verify(now[1] >= last[1] - 0.001 && now[0] >= last[0] - 0.01, "only back: " + last + " to " + now)
            last = now
        }
        compare(panel.slide.holder, "strip")
        up(t, 0, strip, 100, 120)
        verify(wanted)
        tryVerify(() => panel.slide.still && panel.slide.position === 1 && there.position === 1)
    }
    // the speed is the finger's, and nothing is played again.
    function test_a_flick_away_goes_on_from_there() {
        open()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 120, 390)
        drag(t, 0, panel, 120, 390, 250, 5)
        wait(16)
        const at = look()
        verify(at[1] === 1 && at[0] < -80, "whole under the finger")
        let least = at[0]
        const w = whole(), watch = () => { if (w.y > least + 0.01) fail("back in: " + least + " to " + w.y); least = w.y }
        probing = true
        up(t, 0, panel, 120, 250)
        verify(!probing)
        verify(!wanted)
        verify(panel.slide.away > Design.Theme.t.layerNear, "thrown: " + panel.slide.away)
        w.yChanged.connect(watch)
        wait(60)
        w.yChanged.disconnect(watch)
        verify(least < at[0] - 25, "on out: " + at[0] + " to " + least)
        tryVerify(() => !panel.visible)
        open()
        compare(look()[0], 0)
    }
    function test_a_flick_let_go_before_the_capture_shows_there() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 160, 4)
        up(t, 0, strip, 100, 160)
        backdrop(panel).landed = true
        verify(Math.abs(edge() - 160) < 2, "where the finger left it: " + edge())
        compare(there.position, 1)
        tryVerify(() => panel.slide.still)
    }
    function test_nothing_fades_under_a_finger() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        backdrop(panel).landed = true
        drag(t, 0, strip, 100, 4, 40, 4)
        verify(whole().y < 0)
        compare(whole().opacity, 1)
        verify(!whole().layer.enabled)
        up(t, 0, strip, 100, 40)
    }
    function test_second_finger_cancels_the_pull() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        backdrop(panel).landed = true
        drag(t, 0, strip, 100, 4, 200, 10)
        verify(wanted)
        t.stationary(0).press(1, strip.contentItem, 50, 4).commit()
        verify(!wanted)
        verify(!hasInput(panel))
        t.release(0, strip.contentItem, 100, 200).stationary(1).commit()
        drag(t, 1, strip, 100, 4, 250, 5)
        verify(!wanted, "the finger that is left doesn't take over")
        up(t, 1, strip, 100, 250)
        tryVerify(() => !panel.visible)
        test_pull_opens()
    }
    function test_fling_before_the_capture() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 120, 4)
        up(t, 0, strip, 100, 120)
        verify(wanted && panel.visible)
        wait(100)
        verify(!hasInput(panel), "nothing is drawn yet")
        backdrop(panel).landed = true
        verify(hasInput(panel))
        verify(panel.slide.velocity > 2, "leaves with the finger's speed: " + panel.slide.velocity)
        tryVerify(() => panel.slide.position === 1)
    }
    // a window that maps is a px high until niri says how big it is.
    function test_flick_while_the_window_has_no_size() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 24, 3)
        tryVerify(() => panel.mapped, 100)
        const height = panel.height
        panel.height = 1
        drag(t, 0, strip, 100, 24, 50, 3)
        verify(strip.pulling)
        panel.height = height
        drag(t, 0, strip, 100, 50, 110, 2)
        up(t, 0, strip, 100, 110)
        verify(wanted)
        backdrop(panel).landed = true
        verify(panel.slide.velocity > 2, "the finger's speed: " + panel.slide.velocity)
        tryVerify(() => panel.slide.settled)
    }
    function test_still_finger_released_as_the_capture_lands() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 250, 10)
        wait(150)
        backdrop(panel).landed = true
        t.move(0, strip.contentItem, 100, 250.5).commit()
        up(t, 0, strip, 100, 250.5)
        verify(wanted)
        verify(Math.abs(panel.slide.velocity) < 0.5, "the finger's, not the catching up's: " + panel.slide.velocity)
        tryVerify(() => panel.slide.position === 1)
    }
    function test_hidden_under_a_finger() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 200, 6)
        verify(wanted)
        strip.shown = false
        verify(!wanted && !strip.following && !hasInput(panel))
    }
    function test_output_switched_before_the_grant() {
        settling = true
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        drag(t, 0, strip, 100, 4, 120, 4)
        up(t, 0, strip, 100, 120)
        verify(wanted)
        strip.shown = false
        wait(500)
        strip.shown = true
        grant()
        backdrop(panel).landed = true
        verify(Math.abs(panel.slide.velocity) < 0.01, "opens from rest")
        tryVerify(() => panel.slide.position === 1)
    }

    function test_a_hosted_control_opens_its_hosts_card() {
        open()
        const layer = panel.expansionLayer
        panel.openDetail("night")
        compare(panel.expanded, "display")
        tryVerify(() => layer.progress === 1)
        compare(panel.shownView, "displays")
        const parts = []
        const look = item => { if (item.hosted === true) parts.push(item.vertical); for (const c of item.children) look(c) }
        look(layer)
        compare(parts, ["night"])
        // its own tile, where it has one, and a card without it.
        panel.goBack()
        tryVerify(() => !layer.active)
        panel.openDetail("mic")
        compare(panel.expanded, "slot:mic")
        tryVerify(() => layer.progress === 1)
        compare(panel.shownView, "mic")
        parts.length = 0
        look(layer)
        compare(parts, [])
    }
    // S1
    function test_a_hosted_control_is_scrolled_to() {
        registry.cardHeight = 700
        open()
        panel.height = 400
        const layer = panel.expansionLayer
        const parts = () => {
            const found = []
            const look = item => { if (item.hosted !== undefined) found.push(item); for (const c of item.children) look(c) }
            look(layer)
            return found
        }
        const list = () => find(layer, i => "flickableDirection" in i)
        const top = () => parts()[1].mapToItem(list(), 0, 0).y
        const seen = () => top() >= 0 && top() + 44 <= list().height
        panel.openDetail("mic", "sound")
        tryVerify(() => layer.progress === 1 && layer.scrolls)
        compare(parts().map(p => p.vertical), ["sound", "mic"])
        tryVerify(seen, 1000, "asked for")
        parts()[0].implicitHeight = 900
        wait(50)
        verify(seen(), "rows that come in above it: " + top())
        // a finger's scroll stands, until it is asked for again.
        tryCompare(Design.Motion, "active", 0)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 150)
        drag(t, 0, panel, 200, 150, 380, 10)
        up(t, 0, panel, 200, 380)
        tryVerify(() => !list().moving)
        verify(!seen())
        parts()[0].implicitHeight = 910
        wait(50)
        verify(!seen(), "left there")
        const before = parts()[0].asked
        panel.openDetail("mic", "sound")
        tryVerify(seen)
        verify(parts()[0].asked !== before)
        // R2: then its host is.
        panel.openDetail("sound", "sound")
        tryVerify(() => list().contentY === 0)
        list().contentY = 100
        parts()[0].implicitHeight = 920
        wait(50)
        compare(list().contentY, 100, "only when asked")
        panel.goBack()
        tryVerify(() => !layer.active)
        panel.openDetail("sound", "sound")
        tryVerify(() => layer.progress === 1 && layer.scrolls)
        wait(50)
        compare(list().contentY, 0, "its host alone")
        panel.goBack()
        tryVerify(() => !layer.active)
        panel.openDetail("night")
        tryVerify(() => layer.progress === 1)
        const night = find(layer, i => i.vertical === "night")
        tryVerify(() => { const y = night.mapToItem(list(), 0, 0).y; return y >= 0 && y + 44 <= list().height })
        // R1
        verify(registry.cardKeys.length >= 5)
        compare(new Set(registry.cardKeys).size, registry.cardKeys.length)
    }
    // S2: quickshell gives a window whose output went another one, then destroys it.
    function test_holds_go_with_the_screen_they_were_taken_for() {
        const p = panelType.createObject(null, { screen: Qt.application.screens[0], registry: registry })
        p.isOpen = true
        backdrop(p).landed = true
        tryVerify(() => registry.held.length > 0)
        p.screen = { name: "another", width: 1280, height: 800 }
        p.destroy()
        wait(50)
        compare(registry.held, [])
    }
    function test_output_switched_under_a_pull_from_the_bar() {
        openBar()
        const t = touchEvent(bar.contentItem)
        down(t, 0, bar, 1200, 10)
        backdrop(panel).landed = true
        drag(t, 0, bar, 1200, 10, 200, 8)
        verify(wanted)
        bar.controls = null
        verify(!wanted)
        drag(t, 0, bar, 1200, 200, 300, 4)
        up(t, 0, bar, 1200, 300)
        verify(!wanted && !bar.following)
        tryVerify(() => !panel.visible)
        compare(panel.slide.pull, null)
    }

    // ── the open panel's own drag
    function test_drag_up_closes() {
        open()
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 120, 300)
        drag(t, 0, panel, 120, 300, 220, 8)
        verify(panel.slide.position < 1)
        wait(150)
        up(t, 0, panel, 120, 220)
        verify(wanted, "80px, still: comes back")
        tryVerify(() => panel.slide.settled)
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 120, 390)
        drag(t, 1, panel, 120, 390, 190, 8)
        wait(150)
        up(t, 1, panel, 120, 190)
        verify(!wanted)
        tryVerify(() => !panel.visible)
    }
    function test_downward_swipe_during_the_entry() {
        set(true)
        backdrop(panel).landed = true
        wait(20)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 20)
        let last = panel.slideY
        for (let y = 20; y <= 90; y += 7) {
            wait(8)
            t.move(0, panel.ground, 200, y).commit()
            verify(panel.slideY >= last - 0.01, "never back: " + last + " to " + panel.slideY)
            last = panel.slideY
        }
        wait(150)
        up(t, 0, panel, 200, 90)
        verify(wanted, "it never moved toward the bezel")
        tryVerify(() => panel.slide.position === 1)
    }
    function test_second_finger_ends_the_drag() {
        open()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 120, 390)
        drag(t, 0, panel, 120, 390, 200, 8)
        t.stationary(0).press(1, panel.ground, 300, 600).commit()
        verify(!panel.slide.held)
        t.release(0, panel.ground, 120, 200).release(1, panel.ground, 300, 600).commit()
        wait(50)
        verify(wanted, "nor is either a tap outside")
        tryVerify(() => panel.slide.position === 1)
    }
    // Escape mid-drag, then a new pull while the old finger is still down.
    function test_old_drag_lets_the_strip_be() {
        open()
        const old = touchEvent(panel.contentItem)
        down(old, 0, panel, 120, 390)
        drag(old, 0, panel, 120, 390, 300, 8)
        compare(panel.slide.holder, "drag")
        set(false)
        verify(!panel.slide.held)
        const left = panel.slide.position
        tryVerify(() => there.position < 0.6)
        verify(panel.visible, "still leaving")
        const t = touchEvent(strip.contentItem)
        down(t, 1, strip, 100, 4)
        drag(t, 1, strip, 100, 4, 60, 8)
        verify(wanted)
        compare(panel.slide.holder, "strip")
        wait(300)
        const at = panel.slide.position
        // from the bezel, its hidden lead included, as any pull.
        verify(Math.abs(at - left - (60 + panel.slide.lead) / panel.slide.travel) < 0.02, "1:1 from where it was: " + left + " to " + at)
        old.release(0, panel.ground, 120, 300).commit()
        compare(panel.slide.holder, "strip")
        wait(100)
        verify(Math.abs(panel.slide.position - at) < 0.001, "left there")
        drag(t, 1, strip, 100, 60, 260, 5)
        up(t, 1, strip, 100, 260)
        verify(wanted)
        tryVerify(() => panel.slide.position === 1)
    }

    // ── what is under the drag
    // the sound card's slider.
    function slider() { return find(panel.contentItem, i => "tickSnapShare" in i && i.visible) }
    function test_a_slider_being_set_keeps_the_finger() {
        open()
        const s = slider()
        const p = s.mapToItem(panel.ground, s.width * 0.5, s.height / 2)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, p.x, p.y)
        for (let i = 1; i <= 8; i++) { wait(16); t.move(0, panel.ground, p.x + i * 8, p.y).commit() }
        for (let i = 1; i <= 12; i++) { wait(16); t.move(0, panel.ground, p.x + 64, p.y - i * 10).commit() }
        compare(panel.slide.position, 1)
        compare(panel.slide.holder, null)
        up(t, 0, panel, p.x + 64, p.y - 120)
        verify(wanted)
        compare(registry.calls.length, 1)
        verify(registry.calls[0].input > 0.6, "set: " + JSON.stringify(registry.calls))
    }
    function test_a_drag_up_from_a_slider_sets_nothing() {
        open()
        const s = slider()
        const p = s.mapToItem(panel.ground, s.width * 0.8, s.height / 2)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, p.x, p.y)
        drag(t, 0, panel, p.x, p.y, p.y - 200, 10)
        compare(panel.slide.holder, "drag")
        wait(150)
        up(t, 0, panel, p.x, p.y - 200)
        verify(!wanted)
        compare(registry.calls.length, 0)
    }
    function test_tap_toggles_drag_does_not() {
        open()
        let t = touchEvent(panel.contentItem)
        // the wi-fi disc.
        down(t, 0, panel, 64, 58)
        up(t, 0, panel, 64, 58)
        compare(registry.calls.length, 1)
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 64, 80)
        drag(t, 1, panel, 64, 80, 40, 6)
        wait(150)
        up(t, 1, panel, 64, 40)
        compare(registry.calls.length, 1, "let go over the disc again, but it was a drag")
        verify(wanted)
        verify(panel.expanded === "")
    }
    function test_hold_opens_the_card_and_keeps_the_panel() {
        open()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 64, 58)
        tryCompare(panel, "expanded", "connectivity", 1000)
        drag(t, 0, panel, 64, 58, 10, 8)
        compare(panel.slide.position, 1)
        up(t, 0, panel, 64, 10)
        verify(wanted)
        compare(panel.expanded, "connectivity")
    }
    // ── a drag moves the top layer, never one below it
    function card() { return panel.expansionLayer }
    function openCard() {
        open()
        panel.openDetail("sound", "sound")
        tryVerify(() => card().sheet.still && card().progress === 1)
        wait(20)
    }
    // how far the middle of a card is off where it was.
    function off(l, home) {
        const c = l.cardRect
        return { x: c.x + c.width / 2 - home.x - home.width / 2, y: c.y + c.height / 2 - home.y - home.height / 2 }
    }
    // what a card shows is drawn over exactly its rect, laid out at the open one's size.
    function onCard(l) {
        const c = l.cardRect, t = l.target
        if (!c) return
        compare(l.body.width, t.width)
        const r = l.body.mapToItem(l, 0, 0, t.width, t.height)
        for (const k of ["x", "y", "width", "height"]) verify(Math.abs(r[k] - c[k]) < 0.01, k + ": " + r[k] + " on " + c[k] + " at " + l.sheet.position)
    }
    // runs `move`, a finger that takes the card: where it was then, and
    // how many px off that the next move put it, which is no more than the finger's own.
    function taken(move) {
        let from = null, by = -1
        const moved = () => {
            if (from === null || by >= 0) return
            const c = card().cardRect
            by = Math.max(Math.abs(c.x - from.x), Math.abs(c.y - from.y), Math.abs(c.width - from.width), Math.abs(c.height - from.height))
        }
        const held = () => { if (from === null && card().sheet.holder === "drag") from = card().cardRect; else moved() }
        const sheet = card().sheet
        sheet.holderChanged.connect(held)
        sheet.stray.positionChanged.connect(moved)
        try {
            move()
            // Qt can keep the move past the drag threshold until the next frame.
            tryCompare(sheet, "holder", "drag")
        } finally {
            sheet.holderChanged.disconnect(held)
            sheet.stray.positionChanged.disconnect(moved)
        }
        return { from: from, by: by }
    }
    // the same, a frame at a time until it rests.
    function followed(l) {
        let n = 0
        for (; l.active && !l.sheet.still && n < 400; n++) { onCard(l); wait(4) }
        verify(n > 10, "frames: " + n)
        if (l.active) onCard(l)
    }
    function test_the_content_goes_with_the_card() {
        open()
        panel.openDetail("displays", "display")
        followed(card())
        registry.displaysList = [{ output: "eDP-1", label: "built-in", builtin: true, enabled: true, brightness: null, detail: "" }, { output: "HDMI-A-1", label: "desk", builtin: false, enabled: true, brightness: null, detail: "" }]
        wait(20)
        panel.push("displays:HDMI-A-1")
        followed(layers()[0])
        // held by a finger, going back, and into its row.
        for (const l of layers()) {
            for (const far of [50, 150]) {
                const y = l.cardRect.y + 20
                const t = touchEvent(panel.contentItem)
                down(t, far, panel, 200, y)
                for (let i = 1; i <= 8; i++) {
                    wait(16)
                    t.move(far, panel.ground, 200 + i * 6, y + far * i / 8).commit()
                    onCard(l)
                }
                compare(l.sheet.holder, "drag")
                wait(120)
                up(t, far, panel, 248, y + far)
                compare(l.shown, far < 96)
                followed(l)
            }
            tryVerify(() => !l || !l.active)
            wait(20)
        }
    }
    // whichever way it goes, and the glass, its capture and its ink have room for it.
    function test_a_card_stretches_by_the_rule() {
        openCard()
        const home = card().cardRect, y = home.y + home.height / 2
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        let most = 0
        for (let i = 1; i <= 12; i++) {
            wait(16)
            t.move(0, panel.ground, 200 - i * 12, y + i * 25).commit()
            const o = off(card(), home)
            most = Math.max(most, Math.abs(o.x), Math.abs(o.y))
        }
        // qt hands touch moves over once a frame.
        wait(40)
        const o = off(card(), home)
        const slop = Application.styleHints.startDragDistance
        verify(Math.abs(o.y - Logic.stretchOf(300 - slop, home.height)) < 2 && Math.abs(o.x + Logic.stretchOf(144, home.width)) < 5, "both ways: " + o.x + ", " + o.y)
        const spill = Design.Theme.t.liquidGlass.spill, c = card().cardRect
        for (const i of all(card(), i => "card" in i && "bevel" in i || i.layer.enabled && i.width > c.width + spill))
            verify(i.x <= c.x - spill && i.y <= c.y - spill && i.x + i.width >= Math.min(c.x + c.width + spill, card().width) && i.y + i.height >= Math.min(c.y + c.height + spill, card().height), "uncut")
        verify(panel.room + c.x - spill >= 0, "nor by the window")
        verify(card().cardRect.width > home.width * 0.9)
        t.stationary(0).press(1, panel.ground, 300, 600).commit()
        t.release(0, panel.ground, 56, y + 300).release(1, panel.ground, 300, 600).commit()
        for (let n = 0; !card().sheet.still && n < 400; n++) {
            const p = off(card(), home)
            most = Math.max(most, Math.abs(p.x), Math.abs(p.y))
            wait(4)
        }
        verify(most < Logic.stretchOf(300, 200) + 1, "nor springing back: " + most)
        compare(JSON.stringify(card().cardRect), JSON.stringify(home))
    }
    // every item under `item` for which `is` holds.
    function all(item, is) {
        let out = is(item) ? [item] : []
        for (let i = 0; i < item.children.length; i++) out = out.concat(all(item.children[i], is))
        return out
    }
    // the outlines the grid's painters draw, as "x,y,width,height" in the panel.
    function tilesDrawn() {
        const out = []
        for (const glass of all(card().grid, i => "shapes" in i && "draw" in i))
            for (const s of glass.shapes) out.push([s.x, s.y + glass.draw.y, s.width, s.height].join())
        return out.sort()
    }
    // a card out is all there is of what it came from: its glass is one outline, its
    // own rect, and the item it lifted draws nothing itself.
    function alone(l) {
        const glass = all(l, i => "card" in i && "bevel" in i)
        compare(glass.length, 1)
        verify(!("tail" in glass[0]), "no second outline")
        const c = l.cardRect, at = glass[0].mapToItem(l, glass[0].card.x, glass[0].card.y)
        verify(Math.abs(at.x - c.x) < 0.01 && Math.abs(at.y - c.y) < 0.01 && Math.abs(glass[0].card.z - c.width) < 0.01 && Math.abs(glass[0].card.w - c.height) < 0.01, "the card's rect")
        if (l.sourceItem) compare(all(l, i => "hideSource" in i && i.hideSource && i.sourceItem === l.sourceItem).length, 1)
    }
    // a tile is in the grid or it is the card: never both, never neither, however the card goes.
    function test_the_card_is_the_tile_data() {
        return [{ tag: "back" }, { tag: "beside" }, { tag: "flick" }, { tag: "caught" }, { tag: "reopened" }, { tag: "another" }, { tag: "group" }, { tag: "panel" }]
    }
    function test_the_card_is_the_tile(d) {
        open()
        const whole = tilesDrawn()
        const key = d.tag === "group" ? "connectivity" : "display"
        let frames = 0
        const look = () => {
            const now = tilesDrawn()
            if (!card().active) return compare(now.join(" "), whole.join(" "), "all of them")
            const r = panel.slotOf(panel.lifted).rect
            compare(now.join(" "), whole.filter(t => t !== [r.x, r.y, r.width, r.height].join()).join(" "), "all but the card's, where they were")
            compare(now.length, whole.length - 1)
            alone(card())
            frames++
        }
        const rest = () => { for (let n = 0; n < 400 && (n === 0 || layers().some(l => !l.sheet.still)); n++) { look(); wait(4) } look() }
        if (d.tag === "group") panel.openGroup()
        else panel.openDetail("displays", "display")
        verify(card().active)
        rest()
        const c = card().cardRect, y = c.y + 20
        const t = touchEvent(panel.contentItem)
        if (d.tag === "beside") tap(panel, 4, 780)
        else if (d.tag === "flick") {
            down(t, 0, panel, 200, y)
            for (let i = 1; i <= 4; i++) { wait(16); t.move(0, panel.ground, 200, y + i * 20).commit(); look() }
            up(t, 0, panel, 200, y + 80)
        } else if (d.tag === "panel") {
            set(false)
            for (let n = 0; n < 400 && panel.visible; n++) { if (panel.lifted !== "") look(); wait(4) }
            verify(!panel.visible)
            open()
        } else panel.goBack()
        if (d.tag === "caught") {
            tryVerify(() => card().progress < 0.7)
            const at = card().cardRect
            down(t, 1, panel, 200, at.y + 20)
            for (let i = 1; i <= 6; i++) { wait(8); t.move(1, panel.ground, 200, at.y + 20 + i * 5).commit(); look() }
            up(t, 1, panel, 200, at.y + 50)
        }
        if (d.tag === "reopened") {
            tryVerify(() => card().progress < 0.4)
            panel.openDetail("displays", "display")
            rest()
            verify(card().shown && card().progress === 1)
            panel.goBack()
        }
        if (d.tag === "another") {
            panel.openDetail("sound", "sound")
            tryVerify(() => { look(); return panel.lifted === "sound" })
            rest()
            panel.goBack()
        }
        rest()
        tryVerify(() => { look(); return !card().active })
        look()
        verify(frames > 10, "frames: " + frames)
    }
    // the same one card up: the row is the page, and the list keeps all else.
    function test_a_page_is_its_row() {
        openStack()
        const [page, list] = layers()
        const r = row("HDMI-A-1")
        verify(r && page.sourceItem === r)
        const was = JSON.stringify(list.cardRect)
        alone(page)
        alone(list)
        panel.goBack()
        let frames = 0
        for (; layers().length === 2; frames++) {
            alone(page)
            compare(JSON.stringify(list.cardRect), was)
            wait(4)
        }
        verify(frames > 5)
        alone(list)
    }
    // a pull goes on from what is left of the last one.
    function test_pulled_again_on_its_way_home_it_goes_on() {
        openCard()
        const home = card().cardRect, y = home.y + home.height / 2
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        drag(t, 0, panel, 200, y, y + 80, 6)
        wait(120)
        up(t, 0, panel, 200, y + 80)
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 200, y)
        let most = 0
        for (let i = 1; i <= 10; i++) {
            t.move(1, panel.ground, 200, y + i * 8).commit()
            most = Math.max(most, off(card(), home).y)
            wait(4)
        }
        compare(card().sheet.holder, "drag")
        verify(most > 30 && most <= Logic.stretchOf(160, 200), "at most " + most)
        wait(120)
        up(t, 1, panel, 200, y + 80)
        tryVerify(() => card().sheet.still)
        verify(card().shown)
    }
    // the morph stood still under the finger: called off, however fast that was, it doesn't start.
    function test_a_fast_pull_called_off_leaves_the_card_open() {
        openCard()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 340)
        drag(t, 0, panel, 200, 340, 580, 4)
        compare(card().sheet.holder, "drag")
        t.stationary(0).press(1, panel.ground, 300, 600).commit()
        t.release(0, panel.ground, 200, 580).release(1, panel.ground, 300, 600).commit()
        compare(card().sheet.holder, null)
        let least = 1
        for (let n = 0; !card().sheet.still && n < 400; n++) { least = Math.min(least, card().sheet.position); wait(4) }
        verify(least > 0.99, "back to " + least)
        verify(card().shown)
    }
    // a tall card's header takes a drag as far down as it is drawn, also while it opens.
    function test_the_header_is_where_it_is_drawn() {
        registry.cardHeight = 1500
        open()
        panel.openDetail("wifi")
        const l = card()
        let n = 0
        for (; !l.sheet.still; wait(4)) {
            const k = l.cardRect.height / l.target.height, end = l.cardRect.y + Grid.gooHeader * k
            if (k > 0.9 || k < 0.2) continue
            n++
            verify(!l.scrollsAt(200, end - 1), "the header, at " + k)
            verify(l.scrollsAt(200, end + 1), "the list, at " + k)
        }
        verify(n > 2, "frames: " + n)
    }
    // caught again on its way home, it goes on from where it is.
    function test_a_card_is_caught_on_its_way_home() {
        openCard()
        const home = card().cardRect, y = home.y + home.height / 2
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        drag(t, 0, panel, 200, y, y + 80, 6)
        wait(120)
        up(t, 0, panel, 200, y + 80)
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 200, y)
        const jump = taken(() => { for (let i = 1; i <= 20; i++) { wait(4); t.move(1, panel.ground, 200, y - i * 2).commit() } })
        verify(jump.by >= 0 && jump.by < 4, "moves by " + jump.by)
        wait(200)
        const left = off(card(), home).y
        verify(left > -20 && left < Logic.stretchOf(70, 200) - 10, "and it is where the finger has it: " + left)
        up(t, 1, panel, 200, y - 40)
        tryVerify(() => card().sheet.still)
        verify(card().shown)
    }
    function panelStill(what) {
        compare(panel.slideY + 0, 0, what)
        compare(panel.slide.holder, null, what)
        verify(wanted, what)
    }
    function test_a_drag_on_the_card_moves_the_card_data() { return [{ tag: "up", way: -1 }, { tag: "down", way: 1 }] }
    function test_a_drag_on_the_card_moves_the_card(d) {
        openCard()
        const home = card().cardRect, y = home.y + home.height / 2
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        drag(t, 0, panel, 200, y, y + 60 * d.way, 10)
        wait(20)
        compare(card().sheet.holder, "drag")
        const went = off(card(), home).y * d.way
        verify(went > 26 && went < Logic.stretchOf(60, 200), "the way the finger went: " + went)
        verify(card().cardRect.width < home.width && card().cardRect.height < home.height, "smaller")
        onCard(card())
        panelStill("under it")
        wait(120)
        up(t, 0, panel, 200, y + 60 * d.way)
        verify(card().shown, "let go early")
        tryVerify(() => card().sheet.still)
        compare(card().cardRect.y, home.y, "back")
        panelStill("still")
        // further, and slowly.
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 200, y)
        drag(t, 1, panel, 200, y, y + 130 * d.way, 10)
        wait(120)
        const at = card().cardRect
        verify(Math.abs(off(card(), home).y) < Logic.stretchOf(130, 200))
        up(t, 1, panel, 200, y + 130 * d.way)
        compare(panel.expanded, "", "dismissed")
        verify(Math.abs(card().cardRect.y - at.y) < 1, "from where it was")
        panelStill("the panel stays")
        tryVerify(() => !card().active)
        panelStill("and after it")
        // the next one is the panel's.
        t = touchEvent(panel.contentItem)
        down(t, 2, panel, 200, 300)
        drag(t, 2, panel, 200, 300, 200, 6)
        compare(panel.slide.holder, "drag")
        up(t, 2, panel, 200, 200)
    }
    function test_a_flick_dismisses_the_card_with_its_speed() {
        openCard()
        const y = card().cardRect.y + 40
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        drag(t, 0, panel, 200, y, y + 60, 4)
        up(t, 0, panel, 200, y + 60)
        compare(panel.expanded, "")
        verify(card().sheet.velocity < -1, "as fast as the finger: " + card().sheet.velocity)
        panelStill("a flick")
        tryVerify(() => !card().active)
        panelStill("done")
    }
    function test_beside_the_card_is_the_cards_too() {
        openCard()
        const c = card().cardRect
        const y = c.y > 60 ? 30 : c.y + c.height + 60
        verify(!card().covers(200, y))
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        drag(t, 0, panel, 200, y, y + 50, 6)
        compare(card().sheet.holder, "drag")
        panelStill("beside")
        wait(120)
        up(t, 0, panel, 200, y + 50)
        verify(card().shown)
        tryVerify(() => card().sheet.still)
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 200, y)
        drag(t, 1, panel, 200, y, y + 160, 8)
        up(t, 1, panel, 200, y + 160)
        compare(panel.expanded, "")
        panelStill("the panel is next")
    }
    // ── cards over cards
    function layers() { return panel.expansionLayer.parent ? panel.cards.layers : [] }
    function views() { return [panel.shownView].concat(panel.cards.views) }
    function settled() { return layers().every(l => l.sheet.still) }
    function openStack() {
        registry.displaysList = [{ output: "eDP-1", label: "built-in", builtin: true, enabled: true, brightness: null, detail: "" }, { output: "HDMI-A-1", label: "desk", builtin: false, enabled: true, brightness: null, detail: "" }]
        open()
        panel.openDetail("displays", "display")
        tryVerify(settled)
        panel.push("displays:HDMI-A-1")
        tryVerify(settled)
        wait(20)
    }
    function row(output) { return find(card(), i => i.opens === "displays:" + output) }
    function test_a_row_opens_a_card_over_its_own() {
        openStack()
        compare(views().join(), "displays,displays:HDMI-A-1")
        const [page, list] = layers()
        verify(list === card() && page !== list && list.shown && list.progress === 1, "the list stays")
        // out of the row, further in than the list.
        const r = row("HDMI-A-1").mapToItem(card(), 0, 0)
        compare(page.source.y, r.y)
        verify(page.cardRect.width < list.cardRect.width && page.cardRect.x > list.cardRect.x)
        verify(page.cardRect.y >= list.cardRect.y + Grid.gooPeek, "the list's title shows")
        const was = JSON.stringify(list.cardRect)
        panel.goBack()
        compare(panel.topView, "displays")
        tryVerify(() => layers().length === 1)
        compare(JSON.stringify(list.cardRect), was)
        verify(list.shown)
        panel.goBack()
        tryVerify(() => !card().active)
        verify(wanted)
    }
    // the panel, the group, a member, a page over that; every way to dismiss one.
    function test_layers_go_one_at_a_time_data() { return [{ tag: "back" }, { tag: "beside" }, { tag: "drag" }, { tag: "outside" }] }
    function test_layers_go_one_at_a_time(d) {
        openStack()
        panel.push("mic")
        tryVerify(settled)
        wait(20)
        compare(views().length, 3)
        for (let n = 3; n > 0; n--) {
            const top = layers()[0]
            const c = top.cardRect
            if (d.tag === "back") panel.goBack()
            else if (d.tag === "outside") panel.tappedOutside()
            else if (d.tag === "beside") {
                // the padding, however tall the card.
                verify(!top.covers(4, 780))
                tap(panel, 4, 780)
            } else {
                const y = c.y + c.height / 2
                const t = touchEvent(panel.contentItem)
                down(t, n, panel, 200, y)
                drag(t, n, panel, 200, y, y + 150, 8)
                compare(top.sheet.holder, "drag")
                for (const l of layers().slice(1)) verify(!l.sheet.held && l.progress === 1 && l.sheet.stray.position === 0, "those under it hold still")
                panelStill("under " + n)
                up(t, n, panel, 200, y + 150)
            }
            panelStill("still open at " + n)
            compare(top.shown, false)
            tryVerify(() => n === 1 ? !card().active : layers().length === n - 1)
            wait(20)
            compare(card().shown, n > 1)
        }
        // then the panel.
        if (d.tag !== "outside") return
        panel.tappedOutside()
        verify(!wanted)
    }
    function test_a_top_card_let_go_early_comes_back() {
        openStack()
        const page = layers()[0], home = page.cardRect.y
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, home + 100)
        drag(t, 0, panel, 200, home + 100, home + 40, 8)
        compare(page.sheet.holder, "drag")
        compare(card().sheet.holder, null)
        wait(120)
        up(t, 0, panel, 200, home + 40)
        tryVerify(settled)
        compare(page.cardRect.y, home)
        compare(panel.topView, "displays:HDMI-A-1")
    }
    // caught on its way in, turned around on its way out.
    function test_a_stacked_card_turns_around() {
        openStack()
        const page = layers()[0]
        panel.goBack()
        tryVerify(() => page.progress < 0.8)
        const at = page.progress
        panel.push("displays:HDMI-A-1")
        verify(layers()[0] === page && Math.abs(page.progress - at) < 0.001)
        tryVerify(settled)
        verify(page.shown && page.progress === 1)
        // another one waits for it.
        panel.goBack()
        panel.push("displays:eDP-1")
        compare(layers().length, 2)
        tryVerify(() => settled() && panel.topView === "displays:eDP-1")
        compare(layers().length, 2)
    }
    function test_a_display_unplugged_closes_its_page() {
        openStack()
        const list = registry.displaysList
        registry.displaysList = [list[1]]
        wait(20)
        compare(panel.topView, "displays:HDMI-A-1", "the other one: it stays, its row elsewhere")
        const r = row("HDMI-A-1")
        verify(r)
        registry.displaysList = [list[0]]
        compare(panel.topView, "displays")
        tryVerify(() => layers().length === 1)
        verify(card().shown)
        verify(row("eDP-1").visible)
        compare(card().sheet.holder, null)
        // turned off is no unplugging.
        panel.push("displays:eDP-1")
        registry.displaysList = [Object.assign({}, list[0], { enabled: false })]
        wait(20)
        compare(panel.topView, "displays:eDP-1")
    }
    function test_a_page_gone_under_the_finger() {
        openStack()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 340)
        registry.displaysList = [registry.displaysList[0]]
        tryVerify(() => layers().length === 1)
        drag(t, 0, panel, 200, 340, 200, 8)
        compare(card().sheet.stray.position, 0, "nor does the list move instead")
        panelStill("a finger whose layer is gone")
        up(t, 0, panel, 200, 200)
        const again = touchEvent(panel.contentItem)
        down(again, 1, panel, 200, 300)
        drag(again, 1, panel, 200, 300, 360, 6)
        compare(card().sheet.holder, "drag", "the next one does")
        up(again, 1, panel, 200, 360)
    }
    function test_a_detail_asked_for_over_a_stack() {
        openStack()
        panel.openDetail("sound", "sound")
        tryVerify(() => panel.topView === "sound" && settled())
        compare(layers().length, 1)
        // the list again, with its page open: down to the list.
        panel.openDetail("displays", "display")
        tryVerify(() => panel.topView === "displays" && settled())
        panel.push("displays:eDP-1")
        tryVerify(settled)
        panel.openDetail("displays", "display")
        compare(panel.topView, "displays")
        verify(card().shown, "it stayed")
        tryVerify(() => layers().length === 1)
        // a member while the group is out, then another.
        panel.openGroup()
        tryVerify(() => panel.topView === "group" && settled())
        panel.openDetail("wifi")
        tryVerify(settled)
        compare(views().join(), "group,wifi")
        panel.openDetail("bluetooth")
        tryVerify(() => settled() && panel.topView === "bluetooth")
        compare(views().join(), "group,bluetooth")
        // one tile, two views: in, and out again as the other.
        panel.closeExpansion()
        tryVerify(() => !card().active)
        panel.openDetail("wifi")
        tryVerify(settled)
        panel.openDetail("bluetooth")
        tryVerify(() => settled() && panel.topView === "bluetooth")
        compare(views().join(), "bluetooth")
        // both at once.
        panel.closeExpansion()
        tryVerify(() => !card().active)
        panel.navigate("display", ["displays", "displays:eDP-1"])
        tryVerify(() => settled() && panel.topView === "displays:eDP-1")
    }
    function test_closing_the_panel_drops_the_stack() {
        openStack()
        set(false)
        tryVerify(() => !panel.visible)
        compare(layers().length, 1)
        verify(!card().active)
        compare(panel.expanded, "")
        open()
        compare(panel.topView, "")
        panel.openDetail("displays", "display")
        tryVerify(settled)
        panel.push("displays:eDP-1")
        tryVerify(settled)
        panel.keyed = true
        set(false)
        verify(!panel.visible && layers().length === 1)
        verify(!card().active)
    }
    function test_the_card_is_caught_mid_morph() {
        open()
        panel.openDetail("sound", "sound")
        tryVerify(() => card().sheet.position > 0.4)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 340)
        const caught = taken(() => { for (let y = 342; y <= 354; y += 4) { wait(8); t.move(0, panel.ground, 200, y).commit() } })
        verify(caught.by > 0 && caught.by < 4, "taken where it is: " + caught.by)
        const at = card().sheet.position
        verify(at > 0.4 && at < 1, "caught mid-morph: " + at)
        wait(20)
        compare(card().sheet.holder, "drag")
        onCard(card())
        wait(150)
        verify(Math.abs(card().sheet.position - at) < 0.001, "held there")
        panelStill("opening")
        up(t, 0, panel, 200, 354)
        // closing, it is still the top layer where it is drawn.
        panel.closeExpansion()
        verify(card().active)
        const c = card().cardRect
        const again = touchEvent(panel.contentItem)
        down(again, 1, panel, 200, c.y + c.height / 2)
        drag(again, 1, panel, 200, c.y + c.height / 2, c.y + c.height / 2 - 40, 4)
        panelStill("closing")
        up(again, 1, panel, 200, c.y + c.height / 2 - 40)
        tryVerify(() => !card().active)
        panelStill("closed")
    }
    // two fingers taking turns: the one that moves pulls, the other holds, and
    // none that lands or lifts moves it. the last one lets go, and closes nothing.
    function test_two_fingers_staircase_data() { return [{ tag: "card" }, { tag: "panel" }] }
    function test_two_fingers_staircase(d) {
        if (d.tag === "card") openCard()
        else open()
        const home = d.tag === "card" ? card().cardRect : null
        const at = () => home ? off(card(), home).y : panel.slideY
        const t = touchEvent(panel.contentItem)
        const still = (do_, what) => { const was = at(); do_(); wait(40); verify(Math.abs(at() - was) < 0.01, what + ": " + was + " to " + at()) }
        const walk = (id, other, from, to) => {
            for (let i = 1; i <= 8; i++) { wait(16); t.stationary(other).move(id, panel.ground, id ? 300 : 200, from + (to - from) * i / 8).commit() }
            wait(40)
        }
        down(t, 0, panel, 200, 300)
        drag(t, 0, panel, 200, 300, 400, 8)
        wait(40)
        const one = at()
        verify(one > 30)
        still(() => t.stationary(0).press(1, panel.ground, 300, 300).commit(), "landing")
        walk(1, 0, 300, 400)
        const two = at()
        verify(Math.abs(two - Logic.stretchOf(Logic.unstretch(one, 200) + 100, 200)) < 1.5, "it goes on: " + one + " to " + two)
        still(() => t.release(0, panel.ground, 200, 400).stationary(1).commit(), "lifting one")
        still(() => t.press(0, panel.ground, 200, 300).stationary(1).commit(), "and back")
        walk(0, 1, 300, 400)
        verify(at() > two + 8, "and on")
        t.release(0, panel.ground, 200, 400).release(1, panel.ground, 300, 400).commit()
        verify(wanted && (!home || card().shown), "it closes nothing")
        tryVerify(() => home ? card().sheet.still : panel.slide.still)
        verify(Math.abs(at()) < 0.01, "home: " + at())
        panelStill("let go")
    }
    // Escape, or a tap elsewhere, takes the card from the finger: it moves nothing more.
    function test_the_card_closed_under_the_finger_data() { return [{ tag: "Escape" }, { tag: "closed" }] }
    function test_the_card_closed_under_the_finger(d) {
        openCard()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 340)
        drag(t, 0, panel, 200, 340, 400, 6)
        compare(card().sheet.holder, "drag")
        const at = card().cardRect.y
        if (d.tag === "Escape") panel.goBack()
        else panel.closeExpansion()
        verify(Math.abs(card().cardRect.y - at) < 0.01, "from where it was")
        compare(card().sheet.holder, null)
        drag(t, 0, panel, 200, 400, 100, 12)
        panelStill("the finger doesn't take the panel instead")
        tryVerify(() => !card().active)
        drag(t, 0, panel, 200, 100, 20, 4)
        panelStill("nor once it is gone")
        up(t, 0, panel, 200, 20)
        panelStill("lifted")
    }
    function test_the_panel_closed_under_a_dragged_card() {
        openCard()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 340)
        drag(t, 0, panel, 200, 340, 400, 6)
        set(false)
        compare(card().sheet.holder, null)
        up(t, 0, panel, 200, 400)
        tryVerify(() => !panel.visible)
        verify(!card().active)
        compare(panel.expanded, "", "and is gone for the next one")
    }
    function test_beside_a_scrolling_card() {
        registry.cardHeight = 1500
        openCard()
        verify(card().scrolls)
        const t = touchEvent(panel.contentItem)
        // the padding beside it.
        down(t, 0, panel, 4, 300)
        drag(t, 0, panel, 4, 300, 460, 8)
        compare(card().sheet.holder, "drag")
        up(t, 0, panel, 4, 460)
        compare(panel.expanded, "")
        panelStill("beside")
    }
    function test_a_scrolling_card_keeps_the_finger() {
        registry.cardHeight = 1500
        open()
        panel.openDetail("wifi")
        tryVerify(() => panel.expansionLayer.progress === 1)
        verify(panel.expansionLayer.scrolls)
        // its rows wait until it has arrived.
        tryCompare(Design.Motion, "active", 0)
        const list = find(panel.expansionLayer, i => "flickableDirection" in i)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 600)
        drag(t, 0, panel, 200, 600, 300, 10)
        verify(list.contentY > 100, "scrolled: " + list.contentY)
        compare(panel.slide.position, 1)
        up(t, 0, panel, 200, 300)
        verify(wanted)
        // at its end too, or a flick to it would close the panel.
        list.contentY = list.contentHeight - list.height
        const more = touchEvent(panel.contentItem)
        down(more, 1, panel, 200, 600)
        drag(more, 1, panel, 200, 600, 300, 10)
        compare(panel.slide.position, 1)
        up(more, 1, panel, 200, 300)
        verify(wanted)
    }
    function test_a_cards_list_stretches_past_its_ends() {
        registry.cardHeight = 1500
        open()
        panel.openDetail("wifi")
        tryVerify(() => panel.expansionLayer.progress === 1)
        tryCompare(Design.Motion, "active", 0)
        const list = find(panel.expansionLayer, i => "flickableDirection" in i)
        verify(list.interactive)
        const slop = Application.styleHints.startDragDistance
        const drawn = () => -list.contentItem.mapToItem(list, 0, 0).y
        for (const way of [1, -1]) {
            list.contentY = way > 0 ? list.originY - list.topMargin : list.originY + list.contentHeight - list.height
            wait(50)
            const from = list.contentY, x = list.width / 2
            let y = way > 0 ? 80 : list.height - 80
            const t = touchEvent(panel.contentItem)
            const pull = (px, steps) => {
                for (let i = 0; i < steps; i++) {
                    const was = drawn(), by = way * px / steps
                    y += by
                    t.move(0, list, x, y).commit()
                    wait(25)
                    const went = was - drawn()
                    verify(went * by > -0.01 && Math.abs(went) <= Math.abs(by) + 0.01, "the finger " + by + ", the list " + went)
                }
            }
            t.press(0, list, x, y).commit()
            pull(slop + 50, 10)
            fuzzyCompare(from - drawn(), way * 30.9, 0.1)
            pull(100, 10)
            fuzzyCompare(from - drawn(), way * 57.7, 0.1)
            compare(list.contentY, from)
            // back through the end, into the list.
            pull(-190, 19)
            fuzzyCompare(way * (drawn() - from), 40, 0.1)
            pull(100, 10)
            wait(120)
            t.release(0, list, x, y).commit()
            tryVerify(() => Math.abs(drawn() - from) < 0.001 && !list.moving && Design.Motion.active === 0)
        }
        compare(panel.slide.position, 1)
        verify(panel.expanded !== "")
        verify(wanted)
    }
    // too tall for the room under the list's title, a page scrolls; its header drags it.
    function test_a_tall_page_is_dragged_by_its_header() {
        registry.cardHeight = 900
        openStack()
        const [page, list] = layers()
        compare(page.cardRect.y, list.cardRect.y + Grid.gooPeek)
        verify(page.scrolls)
        const flick = find(page, i => "flickableDirection" in i)
        const y = page.cardRect.y + 20
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, y)
        drag(t, 0, panel, 200, y, y + 60, 6)
        compare(page.sheet.holder, "drag")
        compare(flick.contentY, 0)
        wait(120)
        up(t, 0, panel, 200, y + 60)
        tryVerify(settled)
        verify(page.shown)
        // below it, the list; and it scrolls again.
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 200, y + 300)
        drag(t, 1, panel, 200, y + 300, y + 150, 8)
        compare(page.sheet.holder, null)
        verify(flick.contentY > 60, "scrolled: " + flick.contentY)
        up(t, 1, panel, 200, y + 150)
        tryVerify(() => !flick.moving)
        // its header is gone from there now.
        t = touchEvent(panel.contentItem)
        down(t, 2, panel, 200, y)
        drag(t, 2, panel, 200, y, y + 40, 6)
        compare(page.sheet.holder, null)
        up(t, 2, panel, 200, y + 40)
    }
    function test_a_scrolling_grid_keeps_the_finger() {
        open()
        panel.height = 300
        wait(40)
        const grid = find(panel.contentItem, i => "flickableDirection" in i)
        verify(grid.interactive)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 280)
        drag(t, 0, panel, 200, 280, 120, 10)
        verify(grid.contentY > 40, "scrolled: " + grid.contentY)
        compare(panel.slide.position, 1)
        up(t, 0, panel, 200, 120)
        verify(wanted)
    }

    // past its end the grid stretches, its glass with it, and nothing else changes.
    function test_a_list_stretches_past_its_end() {
        open()
        panel.height = 300
        wait(40)
        const grid = find(panel.contentItem, i => "flickableDirection" in i)
        const past = () => grid.contentItem.mapToItem(grid, 0, 0).y + grid.contentY
        const end = grid.contentHeight - grid.height
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 60)
        drag(t, 0, panel, 200, 60, 160, 10)
        wait(40)
        const one = past()
        verify(Math.abs(one - Logic.stretchOf(100, 200)) < 6, "by the rule: " + one)
        compare(grid.contentY, 0)
        compare(panel.glassTop, panel.panelTopGap + one, "its glass too")
        // another finger takes over.
        t.stationary(0).press(1, panel.ground, 300, 60).commit()
        wait(40)
        compare(past(), one, "landing")
        for (let i = 1; i <= 8; i++) { wait(16); t.stationary(0).move(1, panel.ground, 300, 60 + i * 12.5).commit() }
        wait(40)
        const two = past()
        verify(Math.abs(two - Logic.stretchOf(Logic.unstretch(one, 200) + 100, 200)) < 1.5, "it goes on: " + one + " to " + two)
        t.release(0, panel.ground, 200, 160).stationary(1).commit()
        wait(40)
        compare(past(), two, "lifting one")
        t.release(1, panel.ground, 300, 160).commit()
        // caught on its way home, and taken back into the grid.
        tryVerify(() => past() < two / 2)
        t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 200)
        const caught = past()
        verify(caught > 0)
        wait(40)
        compare(past(), caught, "held")
        t.move(0, panel.ground, 200, 199).commit()
        wait(40)
        verify(past() <= caught && past() > caught - 2, "no jump: " + caught + " to " + past())
        drag(t, 0, panel, 200, 199, 80, 12)
        wait(40)
        compare(past(), 0)
        verify(grid.contentY > 10 && grid.contentY < 119, "scrolls on: " + grid.contentY)
        wait(150)
        up(t, 0, panel, 200, 80)
        // thrown at the end, a little.
        grid.contentY = end - 30
        t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 250)
        drag(t, 0, panel, 200, 250, 210, 4)
        up(t, 0, panel, 200, 210)
        let most = 0
        for (let n = 0; n < 300 && (n < 20 || grid.moving || Design.Motion.active > 0); n++) { most = Math.max(most, -past()); wait(4) }
        verify(most > 2 && most < 60, "thrown: " + most)
        compare(past(), 0)
        compare(grid.contentY, end)
        verify(!grid.moving)
        compare(Design.Motion.active, 0, "nothing runs")
        compare(registry.calls.length, 0, "nothing was pressed")
        compare(panel.slide.position, 1)
        verify(wanted)
        // a wheel stops there.
        mouseWheel(grid, 200, 100, 0, -600)
        for (let n = 0; n < 40; n++) { compare(past(), 0); wait(8) }
    }

    // ── taps outside
    function tap(window, x, y) {
        const t = touchEvent(window.contentItem)
        t.press(9, at(window), x, y).commit()
        t.release(9, at(window), x, y).commit()
    }
    function test_tap_outside() {
        open()
        tap(panel, 230, 58)
        verify(wanted, "a gap between tiles")
        tap(panel, 200, 700)
        verify(!wanted, "below the grid")
        tryVerify(() => !panel.visible)
        open()
        panel.openDetail("wifi")
        tryVerify(() => panel.expansionLayer.progress === 1)
        panel.tappedOutside()
        verify(wanted, "the card first")
        compare(panel.expanded, "")
        panel.tappedOutside()
        verify(!wanted)
    }

    // ── lisgd's reports
    function test_reports() {
        let t = touchEvent(strip.contentItem)
        down(t, 0, strip, 195, 4)
        backdrop(panel).landed = true
        drag(t, 0, strip, 195, 4, 260, 8)
        compare(report("topRight"), "ignored", "still down")
        up(t, 0, strip, 195, 260)
        set(false)
        wait(45)
        compare(report("topRight"), "ignored", "closed by hand before the report")
        compare(report("top"), "ignored", "nor does it toggle the bar, outside the corner")
        verify(!wanted && !barVisible)
        wait(300)
        compare(report("top"), "open")
        verify(barVisible)
        compare(report("topRight"), "open")
        verify(wanted)
    }
    function test_report_of_a_swipe_on_the_open_panel() {
        open()
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 410, 20)
        drag(t, 0, panel, 410, 20, 200, 6)
        verify(panel.following)
        up(t, 0, panel, 410, 200)
        verify(wanted)
        compare(report("top"), "ignored")
        verify(!barVisible)
    }

    // ── the bar
    function test_bar_follows() {
        const t = touchEvent(corner.contentItem)
        down(t, 0, corner, 100, 4)
        backdrop(bar).landed = true
        drag(t, 0, corner, 100, 4, 20, 8)
        verify(bar.mapped && !barVisible, "only this one, until it is let go")
        wait(300)
        verify(Math.abs(bar.slide.position * 32 - 20) < 0.5, "its edge is under the finger: " + bar.slide.position * 32)
        drag(t, 0, corner, 100, 20, 6, 4)
        wait(150)
        up(t, 0, corner, 100, 6)
        verify(!barVisible, "put back")
        tryVerify(() => !bar.mapped)
        const again = touchEvent(corner.contentItem)
        down(again, 1, corner, 100, 4)
        backdrop(bar).landed = true
        drag(again, 1, corner, 100, 4, 60, 8)
        up(again, 1, corner, 100, 60)
        verify(barVisible)
        compare(report("top"), "ignored", "or the report would hide it again")
        tryVerify(() => bar.slide.settled)
        compare(bar.slide.position, 1)
        verify(hasInput(bar))
    }
    function test_bar_opened_while_a_finger_puts_it_back() {
        const t = touchEvent(corner.contentItem)
        down(t, 0, corner, 100, 4)
        backdrop(bar).landed = true
        drag(t, 0, corner, 100, 4, 20, 8)
        showBar(true)
        drag(t, 0, corner, 100, 20, 4, 4)
        up(t, 0, corner, 100, 4)
        tryVerify(() => bar.slide.settled)
        compare(bar.slide.position, 1, "`bar show` stands")
        verify(hasInput(bar))
    }
    function test_bar_taps_and_drags() {
        openBar()
        let toggled = 0
        bar.controlCenterToggled.connect(() => toggled++)
        const icons = []
        bar.launcherTapped.connect(icon => icons.push(icon))
        const spaces = find(bar.contentItem, i => i.objectName === "workspaces")
        const p = spaces.mapToItem(bar.contentItem, 30, 14)
        tap(bar, 1200, 16)
        compare(toggled, 1, "the clock")
        tap(bar, 20, 16)
        compare(icons.map(i => [i.x, i.y, i.width, i.height].join()).join(";"), "8,4,32,24", "the launcher button, and where it is")
        tap(bar, p.x, p.y)
        compare(spaces.taps, 1)
        // a drag up closes, and isn't a tap on what it started on.
        const t = touchEvent(bar.contentItem)
        down(t, 0, bar, p.x, 28)
        drag(t, 0, bar, p.x, 28, 4, 6)
        up(t, 0, bar, p.x, 4)
        compare(spaces.taps, 1)
        verify(!barVisible)
        tryVerify(() => !bar.mapped)
    }
    function test_bar_hosts_the_pulls() {
        openBar()
        panel.topInset = 32
        let toggled = 0
        bar.controlCenterToggled.connect(() => toggled++)
        let t = touchEvent(bar.contentItem)
        // from the clock, out and back: a tap would toggle.
        down(t, 0, bar, 1200, 10)
        backdrop(panel).landed = true
        drag(t, 0, bar, 1200, 10, 200, 8)
        verify(wanted)
        wait(300)
        verify(Math.abs(edge() + 32 - 200) < 1.5, "the tiles' edge is under the finger: " + (edge() + 32))
        drag(t, 0, bar, 1200, 200, 12, 8)
        up(t, 0, bar, 1200, 12)
        verify(!wanted)
        compare(toggled, 0)
        verify(barVisible)
        tryVerify(() => !panel.visible)
        t = touchEvent(bar.contentItem)
        down(t, 1, bar, 1200, 10)
        drag(t, 1, bar, 1200, 10, 260, 8)
        up(t, 1, bar, 1200, 260)
        verify(wanted)
        compare(report("top"), "ignored")
        verify(barVisible)
        // down the bar's own quarter: it is open already.
        t = touchEvent(bar.contentItem)
        down(t, 2, bar, 100, 10)
        drag(t, 2, bar, 100, 10, 80, 6)
        up(t, 2, bar, 100, 80)
        compare(report("top"), "ignored", "or lisgd would hide it")
        verify(barVisible)
        tryVerify(() => bar.slide.settled && panel.slide.settled || !panel.slide.revealed)
        set(false)
    }
}
