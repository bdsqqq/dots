// the top edge: the control center and the bar under the finger, offscreen,
// with synthetic touches on the strips, the bar and the panel. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import "design" as Design
import "primitives/FrameLogic.js" as Logic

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

    Component { id: stripType; EdgeStrips {} }
    Component { id: panelType; ControlCenter {} }
    Component { id: barType; Bar {} }
    Component { id: registryType; Registry {} }

    // the shell, without its settling, or with `settling` until grant().
    function set(open) {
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
    // finger `id` down `window` from y to y, in 16ms steps.
    function drag(t, id, window, x, from, to, steps) {
        for (let i = 1; i <= steps; i++) {
            wait(16)
            t.move(id, window.contentItem, x, from + (to - from) * i / steps).commit()
        }
    }
    function down(t, id, window, x, y) { t.press(id, window.contentItem, x, y).commit() }
    function up(t, id, window, x, y) { t.release(id, window.contentItem, x, y).commit() }
    function open() {
        set(true)
        backdrop(panel).landed = true
        tryVerify(() => panel.slide.settled && panel.slide.position === 1)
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
    // the reported fault: it popped in and out.
    function test_open_and_close_ride_the_spring() {
        const seen = []
        const watch = () => seen.push(panel.slide.position)
        set(true)
        backdrop(panel).landed = true
        panel.slide.positionChanged.connect(watch)
        tryVerify(() => panel.slide.settled)
        verify(seen.length > 5 && seen[0] < 0.2, "in steps: " + seen.length)
        for (let i = 1; i < seen.length; i++) verify(seen[i] >= seen[i - 1] - 0.001)
        seen.length = 0
        set(false)
        verify(panel.visible, "the exit plays")
        verify(!hasInput(panel), "without taking input")
        wait(60)
        const at = panel.slide.position, v = panel.slide.velocity
        verify(at > 0 && at < 1 && v < 0)
        // the same owner back mid-exit turns around with its speed.
        set(true)
        compare(panel.slide.position, at)
        compare(panel.slide.velocity, v)
        tryVerify(() => panel.slide.settled)
        compare(panel.slide.position, 1)
        set(false)
        tryVerify(() => !panel.visible)
        // nothing fades: the tiles are drawn whole from the first step.
        compare(find(panel.contentItem, i => i.y === panel.slideY && i.children.length > 1 && i !== backdrop(panel)).opacity, 0)
    }
    function test_nothing_fades() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, strip, 100, 4)
        backdrop(panel).landed = true
        drag(t, 0, strip, 100, 4, 40, 4)
        const tiles = find(panel.contentItem, i => i.y === panel.slideY && i.y !== 0)
        verify(tiles)
        compare(tiles.opacity, 1)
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
        wait(60)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 20)
        let last = panel.slide.position
        for (let y = 20; y <= 90; y += 7) {
            wait(8)
            t.move(0, panel.contentItem, 200, y).commit()
            verify(panel.slide.position >= last - 0.001, "never back: " + last + " to " + panel.slide.position)
            last = panel.slide.position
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
        t.stationary(0).press(1, panel.contentItem, 300, 600).commit()
        verify(!panel.slide.held)
        t.release(0, panel.contentItem, 120, 200).release(1, panel.contentItem, 300, 600).commit()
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
        tryVerify(() => panel.slide.position < 0.1)
        verify(panel.visible, "still leaving")
        const t = touchEvent(strip.contentItem)
        down(t, 1, strip, 100, 4)
        drag(t, 1, strip, 100, 4, 180, 8)
        verify(wanted)
        compare(panel.slide.holder, "strip")
        wait(300)
        const at = panel.slide.position
        old.release(0, panel.contentItem, 120, 300).commit()
        compare(panel.slide.holder, "strip")
        wait(100)
        verify(Math.abs(panel.slide.position - at) < 0.001, "left there")
        drag(t, 1, strip, 100, 180, 260, 5)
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
        const p = s.mapToItem(panel.contentItem, s.width * 0.5, s.height / 2)
        const t = touchEvent(panel.contentItem)
        down(t, 0, panel, p.x, p.y)
        for (let i = 1; i <= 8; i++) { wait(16); t.move(0, panel.contentItem, p.x + i * 8, p.y).commit() }
        for (let i = 1; i <= 12; i++) { wait(16); t.move(0, panel.contentItem, p.x + 64, p.y - i * 10).commit() }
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
        const p = s.mapToItem(panel.contentItem, s.width * 0.8, s.height / 2)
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
    function test_the_card_rides_along() {
        open()
        panel.openDetail("wifi")
        const layer = panel.expansionLayer
        tryVerify(() => layer.progress === 1)
        let t = touchEvent(panel.contentItem)
        down(t, 0, panel, 200, 280)
        drag(t, 0, panel, 200, 280, 200, 8)
        verify(panel.slide.position < 1)
        compare(layer.y, panel.slideY)
        verify(layer.shown)
        wait(150)
        up(t, 0, panel, 200, 200)
        verify(wanted)
        tryVerify(() => panel.slide.settled)
        verify(layer.shown, "back home, still open")
        t = touchEvent(panel.contentItem)
        down(t, 1, panel, 200, 300)
        drag(t, 1, panel, 200, 300, 80, 8)
        up(t, 1, panel, 200, 80)
        verify(!wanted)
        verify(layer.shown, "leaves with the panel")
        tryVerify(() => !panel.visible)
        compare(panel.expanded, "", "and is gone for the next one")
        verify(!layer.active)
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

    // ── taps outside
    function tap(window, x, y) {
        const t = touchEvent(window.contentItem)
        t.press(9, window.contentItem, x, y).commit()
        t.release(9, window.contentItem, x, y).commit()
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
        const spaces = find(bar.contentItem, i => i.objectName === "workspaces")
        const p = spaces.mapToItem(bar.contentItem, 30, 14)
        tap(bar, 1200, 16)
        compare(toggled, 1, "the clock")
        tap(bar, 20, 16)
        compare(Quickshell.launched.length, 1, "the launcher button")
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
