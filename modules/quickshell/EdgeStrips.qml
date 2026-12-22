// EdgeStrips.qml
// the touch strip at an output's right edge: a pull toward the centre drags
// the notification center out under the finger. see docs/FLUID.md
// "edge input"; the axis lock and the release are primitives/edge.ts.
//
// 8px wide and invisible, in niri's outer gap, so it covers no tiled window.
// a touch stays with the surface it landed on, so the strip sees the finger
// wherever it goes, also over the center's own window (tests/edge-vm drives a
// real touchscreen through niri). what lands on the strip and doesn't pull is
// lost to the window under it, but lisgd reads the touchscreen itself: its
// vertical swipes there still switch workspace.
//
// the anchors are logical, so it is the right edge as seen in any rotation.
//
// it only opens: a pull on a center that is already open does nothing.
//
// @prop shown - map it. false over a fullscreen window: a game keeps its edge,
//   and lisgd's open on release is the way in (`qs ipc call edge fallback`)
// @prop center - this output's NotificationCenter, or null
// @prop opened - the center is open or asked for
// @prop pulling - read-only: a finger is dragging the center out
// @prop following - read-only: the finger that pulled is still down, also
//   after a second finger or another surface ended the pull
// @signal requested(open) - ask the shell for the center, or give it back
// @signal missed() - that finger lifted and the center didn't open
// @fn take() - something else took the center: the finger lets go

import QtQuick
import QtQml
import Quickshell
import Quickshell.Wayland
import "primitives/FrameLogic.js" as Logic
import "design" as Design

PanelWindow {
    id: strip

    required screen
    property bool shown: true
    property var center: null
    property bool opened: false
    readonly property bool pulling: pull.swipe.phase === "dragging" && pull.swipe.fingers > 0
    property bool following: false
    // primitives/edge.ts EdgePull.
    property var pull: Logic.noPull

    signal requested(bool open)
    signal missed()

    anchors {
        top: true
        bottom: true
        right: true
    }
    // the rounded corners stay out of it: the top one is another gesture's.
    margins {
        top: Design.Theme.t.screenCornerRadius
        bottom: Design.Theme.t.screenCornerRadius
    }
    implicitWidth: Logic.edgeWidth
    exclusionMode: ExclusionMode.Ignore
    color: "transparent"
    visible: shown
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-edge"
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    Component.onDestruction: reset()

    // unmapped or its output gone (the panel turned off) under a finger: no
    // release will come.
    function reset(): void {
        while (pull.swipe.fingers > 0) lifted(false)
    }
    function landed(x: real, y: real): void {
        const was = pulling
        pull = Logic.edgeDown(pull, x - width, y, Date.now())
        if (was) finish("cancelled")
    }
    function moved(x: real, y: real): void {
        if (pull.swipe.fingers === 0 || !center) return
        const began = !pulling
        pull = began && opened ? Logic.edgeCancel(pull) : Logic.edgeMove(pull, x - width, y, Date.now(), center.visible ? center.position : 0, center.columnWidth)
        if (!pulling) return
        following = true
        center.pullTo(pull.at, pull.swipe.t)
        if (began) requested(true)
    }
    function lifted(released: bool): void {
        if (pull.swipe.fingers === 0) return
        const was = pulling
        pull = Logic.edgeUp(released ? pull : Logic.edgeCancel(pull))
        const opens = was && Logic.edgeOpens(pull, Date.now())
        if (was) finish(opens ? "open" : "closed")
        if (!following || pull.swipe.fingers > 0) return
        following = false
        if (!opens) missed()
    }
    function take(): void {
        if (!pulling) return
        pull = Logic.edgeCancel(pull)
        finish("taken")
    }
    function finish(to: string): void {
        // closed before the pull ends, or the center would take input between.
        if (to === "closed" || to === "cancelled") requested(false)
        if (center) center.pullEnd(to === "open", Logic.edgeVelocity(pull, Date.now()))
        console.info("edge", JSON.stringify({ zone: "right", by: "strip", to: to, at: Math.round(pull.at * 100) / 100, dx: Math.round(pull.dx), dy: Math.round(pull.dy), ms: Date.now() - pull.swipe.t }))
    }

    // one handler per finger, and only a lone finger pulls. remade on each
    // mapping: one whose window goes away under the finger stays active for
    // good. TODO: primitives/Fingers.qml (feat/quickshell-controls-slots) is
    // this with fewer signals; once merged, add `y`, `moved` and `released`
    // there and use it here.
    Item {
        id: fingers
        anchors.fill: parent

        Instantiator {
            model: 10
            active: strip.visible
            onActiveChanged: strip.reset()
            delegate: PointHandler {
                id: finger
                property bool down: false
                parent: fingers
                onActiveChanged: {
                    if (active) {
                        down = true
                        strip.landed(point.scenePosition.x, point.scenePosition.y)
                    }
                    // a release reports its ungrab next, in this same event.
                    else Qt.callLater(finger.gone)
                }
                onPointChanged: if (active && down) strip.moved(point.scenePosition.x, point.scenePosition.y)
                onGrabChanged: (transition, point) => {
                    if (transition === PointerDevice.UngrabPassive || transition === PointerDevice.UngrabExclusive) up(point.state === EventPoint.Released)
                    else if (transition === PointerDevice.CancelGrabPassive || transition === PointerDevice.CancelGrabExclusive) up(false)
                }
                function up(released: bool): void {
                    if (!down) return
                    down = false
                    strip.lifted(released)
                }
                function gone(): void {
                    if (!active) up(false)
                }
            }
        }
    }
}
