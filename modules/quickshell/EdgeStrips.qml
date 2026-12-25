// EdgeStrips.qml
// one touch strip at an output's edge: a pull into the screen drags a surface
// out under the finger (primitives/EdgePull.qml). see docs/FLUID.md "edge
// input"; the axis lock and the release are primitives/edge.ts.
//
// 8px thick and invisible, in niri's outer gap, so it covers no tiled window.
// a touch stays with the surface it landed on, so the strip sees the finger
// wherever it goes, also over the window the pull maps (tests/edge-vm drives a
// real touchscreen through niri). the side and bottom strips share one
// Navigation per output; on the right an inward pull belongs to the center.
//
// the anchors are logical, so they are the edges as seen in any rotation.
//
// @prop zone - "left", "right", "bottom", or a part of the top: "topLeft" | "topRight", a quarter
//   each, or "top", the half between them
// @prop shown - map it. false over a fullscreen window: a game keeps its edge,
//   and lisgd's report on release is the way in (`qs ipc call edge fallback`)
// @prop live - it takes input. false under the bar, which takes these pulls
//   itself: still mapped, as a new window is on screen too late for a finger
//   that lands right after the bar has gone
// @prop holes - what others take of it (primitives/Cover.qml)
// @prop claims - read-only: what it takes, as rects on the output (primitives/Cover.qml)
// @signal tapped() - a tap landed on it. nothing is under it, but it may close
//   what is open
// @prop owner, surface, opened, following, requested(open), finished(to), ended(),
//   take() - EdgePull's; take() also forgets a press
// @fn untap() - a press on it is no tap any more

import QtQuick
import Quickshell
import Quickshell.Wayland
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic
import "design" as Design

PanelWindow {
    id: strip

    required screen
    property string zone: "right"
    property bool shown: true
    property bool live: true
    property alias owner: puller.owner
    property alias surface: puller.surface
    property alias opened: puller.opened
    property alias previewAllowed: puller.previewAllowed
    readonly property alias pulling: puller.pulling
    readonly property alias following: puller.following
    readonly property alias contacts: all.fingers

    property var navigation: null
    readonly property bool side: zone === "left" || zone === "right"
    readonly property bool top: !side && zone !== "bottom"
    readonly property bool hasPull: top || zone === "right"

    signal requested(bool open)
    signal finished(string to)
    signal ended()
    signal tapped()

    property var holes: []
    mask: Primitives.Cover {
        item: strip.live ? all : nothing
        holes: strip.holes
        origin: Qt.point(strip.anchors.left ? 0 : (strip.screen.width - strip.width) / (strip.zone === "top" ? 2 : 1),
                         strip.zone === "bottom" ? strip.screen.height - strip.implicitHeight : strip.margins.top)
    }

    Item { id: nothing; width: 0; height: 0 }

    readonly property var claims: visible && live ? [{
        x: mask.origin.x,
        y: mask.origin.y,
        width: width,
        height: side ? screen.height - margins.top - margins.bottom : implicitHeight
    }] : []

    anchors {
        top: strip.zone !== "bottom"
        bottom: !strip.top
        left: strip.zone === "left" || strip.zone === "topLeft" || strip.zone === "bottom"
        right: strip.zone === "right" || strip.zone === "topRight" || strip.zone === "bottom"
    }
    // the horizontal strips own the corners.
    margins {
        top: strip.side ? Math.max(Logic.edgeWidth, Design.Theme.t.screenCornerRadius) : 0
        bottom: strip.margins.top
    }
    implicitWidth: side ? Logic.edgeWidth : zone === "top" ? screen.width - Logic.edgeQuarter(screen.width) * 2 : Logic.edgeQuarter(screen.width)
    implicitHeight: Logic.edgeWidth
    exclusionMode: ExclusionMode.Ignore
    color: "transparent"
    visible: shown
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-edge"
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    function take(): void {
        puller.take()
        untap()
    }
    function untap(): void { all.untap() }

    Primitives.EdgePull {
        id: puller
        zone: strip.zone
        top: strip.top
        bezel: strip.top ? (surface ? -surface.lead : 0) : strip.width
        showing: strip.shown
        onPullingChanged: if (pulling) all.untap()
        onRequested: (open) => strip.requested(open)
        onFinished: (to) => strip.finished(to)
        onEnded: strip.ended()
    }
    Primitives.Fingers {
        id: all
        anchors.fill: parent
        showing: strip.visible
        onReset: {
            puller.reset()
            if (!showing) strip.navigation?.reset()
        }
        // the launcher and navigation follow the output, the center its own bezel.
        readonly property real along: strip.top ? strip.mask.origin.x : 0
        onLanded: (x, y, device) => {
            if (strip.hasPull) puller.landed(x + along, y)
            strip.navigation?.landed(strip.zone, x + strip.mask.origin.x, y + strip.mask.origin.y, device, strip.devicePixelRatio)
        }
        onMoved: (x, y, velocity) => {
            if (strip.hasPull) puller.moved(x + along, y, velocity)
            strip.navigation?.moved(x + strip.mask.origin.x, y + strip.mask.origin.y)
        }
        onLifted: (released, point) => {
            if (strip.hasPull) puller.lifted(released, strip.owner === "launcher" || strip.zone === "right" ? point : null)
            strip.navigation?.lifted(released, point)
        }
        onTapped: strip.tapped()
    }
}
