// the right strip and the notification center together, offscreen, under
// synthetic touches: what tests/edge-vm can't time or see. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell.Wayland
import "design" as Design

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
    Component { id: centerType; NotificationCenter {} }
    Component { id: niriType; NiriState {} }
    QtObject { id: log; property var entries: [] }

    // the shell, without its settling.
    function set(open) {
        wanted = open
        if ("opened" in strip) strip.opened = open
        center.isOpen = open
    }
    function init() {
        const screen = Qt.application.screens[0]
        wanted = false
        center = centerType.createObject(null, { screen: screen, history: log })
        strip = stripType.createObject(null, { screen: screen, center: center })
        strip.requested.connect(set)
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
    function backdrop() { return child("landed") }
    function hasInput() {
        return center.wlr_keyboardFocus !== WlrKeyboardFocus.None || (center.mask.item !== null && center.mask.item.width > 0)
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
    function test_niri_ready() {
        const niri = niriType.createObject(test)
        const screen = { name: "eDP-1", width: 1280, height: 800 }
        const say = (event) => niri._socket.parser.read(JSON.stringify(event))
        const workspaces = { WorkspacesChanged: { workspaces: [{ id: 1, output: "eDP-1", is_active: true, active_window_id: 7 }] } }
        const windows = { WindowsChanged: { windows: [{ id: 7, workspace_id: 1, layout: { tile_size: [1280, 800] } }] } }
        verify(niri._socket.connected)
        // what the strip maps on (shell.qml).
        let mapped = false
        const look = () => { mapped = mapped || (niri.ready && !niri.fullscreenOn(screen)) }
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
}
