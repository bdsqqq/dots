// the right strip and the notification center together, offscreen, under
// synthetic touches: what tests/edge-vm can't time or see. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell.Wayland
import "design" as Design
import "primitives/FrameLogic.js" as Logic

TestCase {
    id: test
    name: "edge"
    when: windowShown
    width: 100
    height: 100
    visible: true

    property var strip: null
    property var center: null
    property bool wanted: false

    Component { id: stripType; EdgeStrips {} }
    // as on a quickshell with quickshell-input-only.patch; the stub is one without.
    Component { id: patchedType; EdgeStrips { property bool inputOnly: false } }
    Component { id: centerType; NotificationCenter {} }
    Component { id: niriType; NiriState {} }
    QtObject { id: log; property var entries: [] }

    // the shell, without its settling, or with `settling` until grant().
    property bool settling: false
    function set(open) {
        wanted = open
        if ("opened" in strip) strip.opened = open
        if (!open || !settling) center.isOpen = open
        if (!open) strip.take()
    }
    function grant() { center.isOpen = wanted }
    property real endedAt: -Infinity
    function lifted() { endedAt = Date.now() }
    // lisgd's report, as shell.qml edgeFallback.
    function report() {
        const to = Logic.edgeFallback(strip.following || center.following === true, endedAt, wanted, Date.now())
        if (to === "open") set(true)
        return to
    }
    function init() {
        const screen = Qt.application.screens[0]
        wanted = false
        settling = false
        center = centerType.createObject(null, { screen: screen, history: log })
        strip = stripType.createObject(null, { screen: screen, surface: center.slide, owner: "center" })
        endedAt = -Infinity
        strip.requested.connect(set)
        strip.ended.connect(lifted)
        if (center.ended) center.ended.connect(lifted)
        center.closeRequested.connect(() => set(false))
        waitForRendering(strip.contentItem)
    }
    function cleanup() {
        strip.destroy()
        center.destroy()
        wait(20)
    }
    // the center's child with that property: its Fluid, or the stub capture.
    function child(property) {
        const all = center.contentItem.children
        for (let i = 0; i < all.length; i++) if (property in all[i]) return all[i]
        return null
    }
    function backdrop() { return child("mipmap") }
    function hasInput() {
        return center.wlr_keyboardFocus !== WlrKeyboardFocus.None || (center.mask.item !== null && center.mask.item.width > 0)
    }
    // opened by a tap: not a frame of it is there yet.
    function test_nothing_undrawn_takes_input() {
        set(true)
        backdrop().landed = true
        compare(motion().there.position, 0)
        verify(!hasInput())
        tryVerify(hasInput, 200)
        verify(motion().there.position > 0 && motion().there.position < 0.9)
        tryVerify(() => motion().still)
        // by a key it is all there.
        center.keyed = true
        set(false)
        set(true)
        backdrop().landed = true
        verify(hasInput() && motion().there.position === 1)
    }
    // finger `id` to x px from the bezel, in 16ms steps.
    function drag(t, id, y, from, to, steps) {
        for (let i = 1; i <= steps; i++) {
            wait(16)
            t.move(id, strip.contentItem, 8 + from + (to - from) * i / steps, y).commit()
        }
    }
    function down(t, id, y) { t.press(id, strip.contentItem, 4, y).commit() }
    function up(t, id, x, y) { t.release(id, strip.contentItem, 8 + x, y).commit() }

    function test_a_strip_has_no_renderer_and_all_its_input() {
        failOnWarning(/inputOnly/)
        const screen = Qt.application.screens[0]
        for (const type of [stripType, patchedType]) {
            const it = type.createObject(null, { screen: screen, surface: center.slide, owner: "center" })
            compare(it.inputOnly, type === patchedType ? true : undefined)
            verify(it.live && it.shown && it.visible)
            compare(it.claims.length, 1)
            tryVerify(() => it.mask.item.width > 0 && it.mask.item.height > 0)
            it.destroy()
        }
    }
    function test_pull_opens() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -250, 10)
        verify(wanted)
        verify(!hasInput(), "not under the finger")
        backdrop().landed = true
        up(t, 0, -250, 300)
        verify(wanted)
        verify(hasInput())
        tryVerify(() => center.position === 1)
        compare(Design.Motion.active, 0)
    }
    function test_three_fingers_open_nothing() {
        const t = touchEvent(strip.contentItem)
        t.press(0, strip.contentItem, 4, 200).press(1, strip.contentItem, 4, 300).press(2, strip.contentItem, 4, 400).commit()
        for (let x = -20; x >= -300; x -= 20) {
            wait(8)
            t.move(0, strip.contentItem, x, 200).move(1, strip.contentItem, x, 300).move(2, strip.contentItem, x, 400).commit()
            verify(!wanted)
        }
        t.release(0, strip.contentItem, -300, 200).release(1, strip.contentItem, -300, 300).release(2, strip.contentItem, -300, 400).commit()
        verify(!wanted)
        wait(20)
        test_pull_opens()
    }
    function test_second_finger_cancels_the_pull() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -250, 10)
        backdrop().landed = true
        verify(wanted)
        t.stationary(0).press(1, strip.contentItem, 4, 500).commit()
        verify(!wanted)
        verify(!hasInput())
        t.move(0, strip.contentItem, -300, 300).stationary(1).commit()
        t.release(0, strip.contentItem, -300, 300).stationary(1).commit()
        drag(t, 1, 500, -4, -250, 5)
        verify(!wanted, "the finger that is left doesn't take over")
        up(t, 1, -250, 500)
        verify(!wanted)
        tryVerify(() => !center.visible)
        test_pull_opens()
    }
    function test_hidden_under_a_finger() {
        let t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -250, 10)
        verify(wanted)
        strip.shown = false
        verify(!wanted)
        verify(!strip.following)
        verify(!hasInput())
        wait(50)
        strip.shown = true
        waitForRendering(strip.contentItem)
        // the old finger's release goes to the surface that is gone.
        t = touchEvent(strip.contentItem)
        down(t, 7, 300)
        drag(t, 7, 300, -4, -250, 10)
        verify(wanted, "the next pull")
        up(t, 7, -250, 300)
        verify(wanted)
    }
    function test_fling_before_the_capture() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -120, 4)
        up(t, 0, -120, 300)
        verify(wanted)
        verify(center.visible)
        verify(!hasInput(), "nothing is drawn yet")
        wait(100)
        verify(!hasInput())
        backdrop().landed = true
        verify(hasInput())
        const v = child("velocity").velocity
        verify(v > 3, "leaves with the finger's speed, in widths/s: " + v)
        tryVerify(() => center.position === 1)
    }
    function test_abandoned_before_the_capture() {
        const t = touchEvent(strip.contentItem)
        let held = false
        const watch = () => { held = held || hasInput() }
        center.wlr_keyboardFocusChanged.connect(watch)
        center.mask.itemChanged.connect(watch)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -60, 20)
        wait(100)
        up(t, 0, -60, 300)
        verify(!wanted)
        verify(!center.visible)
        verify(!hasInput())
        verify(!held, "never, not even in between")
    }
    function test_abandoned_after_the_capture() {
        const t = touchEvent(strip.contentItem)
        let held = false
        const watch = () => { held = held || hasInput() }
        center.wlr_keyboardFocusChanged.connect(watch)
        center.mask.itemChanged.connect(watch)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -60, 20)
        backdrop().landed = true
        wait(100)
        up(t, 0, -60, 300)
        verify(!wanted)
        verify(!hasInput())
        tryVerify(() => !center.visible)
        verify(!held, "never, not even in between")
    }
    function test_already_open() {
        set(true)
        backdrop().landed = true
        tryVerify(() => center.position === 1)
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -200, 5)
        drag(t, 0, 300, -200, -10, 5)
        up(t, 0, -10, 300)
        verify(wanted)
        compare(center.position, 1)
        verify(hasInput())
    }
    function test_niri_navigation() {
        const niri = niriType.createObject(test)
        const say = event => niri._socket.parser.read(JSON.stringify(event))
        const spaces = { WorkspacesChanged: { workspaces: [{ id: 4, is_focused: true, active_window_id: 7 }] } }
        const windows = { WindowsChanged: { windows: [] } }
        let changes = 0
        niri.navigationStateChanged.connect(() => changes++)
        say(spaces)
        compare(niri.navigationState, null)
        say(windows)
        compare(niri.navigationState, { workspace: 4, window: 7, overview: null })
        say({ WindowLayoutsChanged: { changes: [] } })
        say({ MonitorsPowerChanged: { on: true } })
        compare(changes, 1)
        say({ OverviewOpenedOrClosed: { is_open: true } })
        compare(niri.navigationState.overview, true)
        say({ WorkspaceActiveWindowChanged: { workspace_id: 4, active_window_id: 8 } })
        compare(niri.navigationState.window, 8)
        compare(changes, 3)
        niri._socket.connected = false
        compare(niri.navigationState, null)
        niri._socket.connected = true
        say(windows)
        compare(niri.navigationState, null)
        say(spaces)
        compare(niri.navigationState, { workspace: 4, window: 7, overview: null })
        niri.destroy()
    }
    function test_niri_navigation_bounds() {
        const niri = niriType.createObject(test)
        const say = event => niri._socket.parser.read(JSON.stringify(event))
        const right = () => Logic.niriCanNavigate(niri.navigationState, "focus-column-right")
        const tile = (id, x) => ({ id, workspace_id: 4, layout: { pos_in_scrolling_layout: [x, 1] } })
        say({ WorkspacesChanged: { workspaces: [{ id: 4, idx: 1, output: "eDP-1", is_focused: true, active_window_id: 7 }] } })
        compare(right(), null)
        say({ WindowsChanged: { windows: [tile(7, 1)] } })
        compare(right(), false)
        let changes = 0
        niri.navigationStateChanged.connect(() => changes++)
        say({ WindowOpenedOrChanged: { window: tile(8, 2) } })
        compare(right(), true)
        say({ WindowLayoutsChanged: { changes: [[8, { pos_in_scrolling_layout: [2, 1], tile_size: [400, 200] }]] } })
        compare(changes, 1)
        say({ WindowClosed: { id: 8 } })
        compare(right(), false)
        compare(changes, 2)
        niri.destroy()
    }
    function test_niri_ready() {
        const niri = niriType.createObject(test)
        const screen = { name: "eDP-1", width: 1280, height: 800 }
        const say = (event) => niri._socket.parser.read(JSON.stringify(event))
        const workspaces = { WorkspacesChanged: { workspaces: [{ id: 1, output: "eDP-1", is_active: true, active_window_id: 7 }] } }
        const windows = { WindowsChanged: { windows: [{ id: 7, workspace_id: 1, layout: { tile_size: [1280, 800] } }] } }
        verify(niri._socket.connected)
        // what the strip maps on (shell.qml).
        let mapped = false
        const look = () => { mapped = mapped || niri.clearOn(screen) }
        niri.readyChanged.connect(look)
        niri.tilesChanged.connect(look)
        verify(!niri.ready)
        say(workspaces)
        verify(!niri.ready)
        say(windows)
        verify(niri.ready)
        verify(niri.fullscreenOn(screen))
        niri._socket.connected = false
        verify(!niri.ready)
        niri._socket.connected = true
        verify(!niri.ready, "the replay starts over")
        say(workspaces)
        verify(!niri.ready)
        say(windows)
        verify(niri.ready)
        verify(!mapped, "never over the fullscreen window")
        niri.destroy()
    }
    // the center's Fluid.
    function motion() { return child("velocity") }
    // a drag on the center's own window, x px from the bezel.
    function dragCenter(t, id, from, to, steps) {
        for (let i = 1; i <= steps; i++) {
            wait(8)
            t.move(id, center.contentItem, center.width + from + (to - from) * i / steps, 300).commit()
        }
    }
    function test_inward_swipe_during_the_entry() {
        set(true)
        backdrop().landed = true
        wait(20)
        const t = touchEvent(center.contentItem)
        t.press(0, center.contentItem, center.width - 4, 300).commit()
        const in_ = () => -motion().offset
        let last = in_()
        verify(motion().there.position < 0.8, "still entering: " + motion().there.position)
        for (let x = -10; x >= -69; x -= 6) {
            wait(8)
            t.move(0, center.contentItem, center.width + x, 300).commit()
            verify(in_() >= last - 0.001, "never back out: " + last + " to " + in_())
            last = in_()
        }
        wait(150)
        t.release(0, center.contentItem, center.width - 69, 300).commit()
        verify(wanted, "it never moved toward the bezel")
        tryVerify(() => center.position === 1)
    }
    function test_outward_drag_during_the_entry_closes() {
        set(true)
        backdrop().landed = true
        tryVerify(hasInput, 200)
        verify(!motion().there.settled)
        const t = touchEvent(center.contentItem)
        t.press(0, center.contentItem, center.width - 50, 300).commit()
        dragCenter(t, 0, -50, -4, 5)
        t.release(0, center.contentItem, center.width - 4, 300).commit()
        verify(!wanted)
        tryVerify(() => !center.visible)
    }
    function test_drag_home_closes_past_a_third() {
        set(true)
        backdrop().landed = true
        tryVerify(() => center.position === 1)
        let t = touchEvent(center.contentItem)
        t.press(0, center.contentItem, center.width - 300, 300).commit()
        dragCenter(t, 0, -300, -240, 8)
        wait(150)
        t.release(0, center.contentItem, center.width - 240, 300).commit()
        verify(wanted, "short of a third")
        tryVerify(() => center.position === 1)
        t = touchEvent(center.contentItem)
        t.press(1, center.contentItem, center.width - 300, 300).commit()
        dragCenter(t, 1, -300, -100, 8)
        wait(150)
        t.release(1, center.contentItem, center.width - 100, 300).commit()
        verify(!wanted)
    }
    function test_still_finger_released_as_the_capture_lands() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -250, 10)
        wait(150)
        backdrop().landed = true
        t.move(0, strip.contentItem, 8 - 250.5, 300).commit()
        up(t, 0, -250.5, 300)
        verify(wanted)
        const v = motion().velocity
        verify(Math.abs(v) < 0.5, "a still finger throws nothing, in widths/s: " + v)
        let most = 0
        const watch = () => { most = Math.max(most, center.position) }
        center.positionChanged.connect(watch)
        tryVerify(() => center.position === 1)
        verify(most < 1.05, "no bounce: " + most)
    }
    function test_reversal_released_as_the_capture_lands() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -340, 10)
        // longer than the 80ms its speed is measured over.
        drag(t, 0, 300, -340, -300, 8)
        backdrop().landed = true
        t.move(0, strip.contentItem, 8 - 299, 300).commit()
        up(t, 0, -299, 300)
        const v = motion().velocity
        verify(v < 0, "leaves the way the finger went, in widths/s: " + v)
    }
    function test_taken_as_the_capture_lands() {
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -250, 10)
        wait(150)
        backdrop().landed = true
        t.move(0, strip.contentItem, 8 - 250.5, 300).commit()
        set(false)
        const v = motion().velocity
        verify(Math.abs(v) < 0.5, "in widths/s: " + v)
        tryVerify(() => !center.visible)
    }
    function test_superseded_before_the_grant() {
        settling = true
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -120, 4)
        up(t, 0, -120, 300)
        verify(wanted)
        verify(!center.visible)
        // the launcher, then a toggle.
        set(false)
        set(true)
        grant()
        backdrop().landed = true
        const v = motion().velocity
        verify(Math.abs(v) < 0.01, "the manual open starts from rest, in widths/s: " + v)
        tryVerify(() => center.position === 1)
    }
    // S14.
    function test_old_center_drag_lets_the_strip_be() {
        set(true)
        backdrop().landed = true
        tryVerify(() => motion().still)
        const old = touchEvent(center.contentItem)
        old.press(0, center.contentItem, center.width - 300, 300).commit()
        dragCenter(old, 0, -300, -200, 8)
        verify(motion().held)
        verify(center.position < 0.9)
        set(false)
        verify(!motion().held)
        const left = center.position
        tryVerify(() => motion().there.position < 0.6)
        verify(center.visible, "still leaving, the old finger still down")
        compare(center.position, left, "from where that one left it")
        const t = touchEvent(strip.contentItem)
        down(t, 1, 300)
        drag(t, 1, 300, -4, -60, 8)
        verify(wanted)
        wait(300)
        const at = center.position
        verify(Math.abs(at - left - 60 / center.columnWidth) < 0.02, "1:1 from there: " + left + " to " + at)
        compare(motion().there.position, 1, "and all there")
        old.release(0, center.contentItem, center.width - 200, 300).commit()
        verify(motion().held, "still the strip's")
        wait(100)
        verify(Math.abs(center.position - at) < 0.001, "left there: " + at + " to " + center.position)
        drag(t, 1, 300, -60, -250, 5)
        up(t, 1, -250, 300)
        verify(wanted)
        tryVerify(() => motion().still && center.position === 1)
        compare(Design.Motion.active, 0)
    }
    // S15.
    function inward(from) {
        set(true)
        backdrop().landed = true
        tryVerify(() => motion().still)
        const t = touchEvent(center.contentItem)
        t.press(0, center.contentItem, center.width + from, 300).commit()
        dragCenter(t, 0, from, from - 150, 8)
        return t
    }
    function test_report_of_a_swipe_on_the_open_center() {
        const t = inward(-4)
        t.release(0, center.contentItem, center.width - 154, 300).commit()
        verify(wanted)
        set(false)
        wait(45)
        compare(report(), "ignored")
        verify(!wanted, "closed by hand stays closed")
        wait(300)
        compare(report(), "open", "a later swipe is another finger's")
    }
    function test_report_of_a_swipe_still_down_as_it_closes() {
        const t = inward(-4)
        set(false)
        compare(report(), "ignored")
        t.release(0, center.contentItem, center.width - 154, 300).commit()
        wait(45)
        compare(report(), "ignored")
        verify(!wanted)
    }
    function test_swipe_off_the_edge_is_not_lisgds() {
        const t = inward(-100)
        t.release(0, center.contentItem, center.width - 250, 300).commit()
        set(false)
        compare(report(), "open")
    }
    // S18.
    function test_output_switched_before_the_grant() {
        settling = true
        const t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -120, 4)
        up(t, 0, -120, 300)
        verify(wanted)
        // the popups move to another output, and back a second later.
        strip.shown = false
        wait(1000)
        strip.shown = true
        grant()
        backdrop().landed = true
        const v = motion().velocity
        verify(Math.abs(v) < 0.01, "opens from rest, in widths/s: " + v)
        tryVerify(() => center.position === 1)
    }
    function test_followed_until_it_lifts() {
        let ended = 0
        strip.ended.connect(() => ended++)
        let t = touchEvent(strip.contentItem)
        down(t, 0, 300)
        drag(t, 0, 300, -4, -250, 10)
        verify(strip.following)
        up(t, 0, -250, 300)
        verify(!strip.following)
        compare(ended, 1, "also after a pull that opened")
        wait(20)
        t = touchEvent(strip.contentItem)
        down(t, 1, 300)
        drag(t, 1, 300, -4, -200, 5)
        verify(strip.following, "and on an open center: lisgd reports it too")
        up(t, 1, -200, 300)
        compare(ended, 2)
    }
    function test_dialog_over_fullscreen() {
        const niri = niriType.createObject(test)
        const screen = { name: "eDP-1", width: 1280, height: 800 }
        const say = (event) => niri._socket.parser.read(JSON.stringify(event))
        say({ WorkspacesChanged: { workspaces: [{ id: 1, output: "eDP-1", is_active: true, active_window_id: 7 }] } })
        say({ WindowsChanged: { windows: [
            { id: 7, workspace_id: 1, is_floating: false, layout: { tile_size: [1280, 800], tile_pos_in_workspace_view: [0, 0] } },
            { id: 8, workspace_id: 1, is_floating: true, layout: { tile_size: [400, 300], tile_pos_in_workspace_view: [440, 250] } }
        ] } })
        verify(niri.fullscreenOn(screen))
        say({ WorkspaceActiveWindowChanged: { workspace_id: 1, active_window_id: 8 } })
        verify(!niri.fullscreenOn(screen), "no veil: it may as well be maximized")
        verify(!niri.clearOn(screen), "no strip: it may be a game")
        say({ WindowLayoutsChanged: { changes: [[7, { tile_size: [900, 784], tile_pos_in_workspace_view: [8, 8] }]] } })
        verify(niri.clearOn(screen))
        niri.destroy()
    }
}
