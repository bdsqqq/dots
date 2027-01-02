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
// @prop shown - offer input. false over a fullscreen window: a game keeps its edge,
//   and EdgeStream can feed the same pull without mapping a window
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
    // a Wayland touch stays on its first surface. a retained
    // window has no input region or claims, but must finish that touch.
    property bool mapped: shown
    property bool nativeTouch: false
    property bool nativeDrag: false
    property bool live: true
    property alias owner: puller.owner
    property alias surface: puller.surface
    property alias opened: puller.opened
    property alias previewAllowed: puller.previewAllowed
    readonly property alias pulling: puller.pulling
    readonly property alias following: puller.following
    readonly property alias contacts: all.fingers

    property var navigation: null
    // The top/bottom window can land a finger nearer the side bezel.
    property string navZone: ""
    property var topCorner: null
    readonly property bool navigating: navZone !== ""
    readonly property bool ownsRight: navZone === "right"
    readonly property Primitives.EdgePull rightPull: zone === "right" ? puller : cornerPull
    property Primitives.EdgePull cornerPull: null
    property bool suppress: false
    readonly property alias observed: puller.observed
    onSuppressChanged: {
        if (!suppress || !contacts || all.ignored || observed) return
        all.ignored = true
        nativeTouch = false
        nativeDrag = false
        untap()
        puller.reset()
        cornerPull?.reset()
        if (navigating) navigation?.reset()
        navZone = ""
        topCorner = null
    }
    Connections {
        target: strip.navigation
        function onCancelled(): void {
            if (strip.ownsRight) strip.rightPull.cancel(false)
            if (strip.navigating) strip.nativeDrag = false
        }
    }
    readonly property bool side: zone === "left" || zone === "right"
    readonly property bool top: !side && zone !== "bottom"
    readonly property bool hasPull: top || zone === "right"

    signal requested(bool open)
    signal finished(string to)
    signal ended()
    signal tapped()

    property var holes: []
    mask: Primitives.Cover {
        item: strip.shown && strip.live ? all : nothing
        holes: strip.holes
        origin: Qt.point(strip.anchors.left ? 0 : (strip.screen.width - strip.width) / (strip.zone === "top" ? 2 : 1),
                         strip.zone === "bottom" ? strip.screen.height - strip.implicitHeight : strip.margins.top)
    }

    Item { id: nothing; width: 0; height: 0 }

    readonly property var claims: shown && visible && live ? [{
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
    // The horizontal windows receive corner presses, not necessarily their gestures.
    readonly property real sideInset: side ? Math.max(Logic.edgeWidth, Design.Theme.t.screenCornerRadius) : 0
    margins {
        top: strip.sideInset
        bottom: strip.sideInset
    }
    implicitWidth: side ? Logic.edgeWidth : zone === "top" ? screen.width - Logic.edgeQuarter(screen.width) * 2 : Logic.edgeQuarter(screen.width)
    implicitHeight: Logic.edgeWidth
    exclusionMode: ExclusionMode.Ignore
    color: "transparent"
    visible: mapped
    // it draws nothing: no renderer for it. set here, not bound, as a quickshell
    // without quickshell-input-only.patch has no such property.
    Component.onCompleted: if ("inputOnly" in strip) strip.inputOnly = true
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-edge"
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    function take(): void {
        puller.take()
        untap()
    }
    function untap(): void { all.untap() }
    function retire(): void {
        if (!contacts) return
        all.retire()
        if (navigating) navigation?.reset()
        navZone = ""
        topCorner = null
    }

    Primitives.EdgePull {
        id: puller
        zone: strip.zone
        by: strip.streamSize ? "stream" : "strip"
        top: strip.top
        bezel: strip.top ? strip.barInset - (surface ? surface.lead : 0) : observed ? strip.extent.width : strip.width
        showing: strip.mapped
        onPullingChanged: if (pulling) {
            all.untap()
            if (strip.nativeTouch) strip.nativeDrag = true
        }
        onRequested: (open) => strip.requested(open)
        onFinished: (to) => {
            if (strip.ownsRight && to === "taken") strip.navigation.cancel()
            strip.finished(to)
            if (to === "taken" || (to === "cancelled" && strip.navigation?.nav.swipe.phase !== "dragging"))
                strip.nativeDrag = false
        }
        onEnded: strip.ended()
    }
    // native input is strip-local; observed input has a virtual scene the
    // size of the output, even when the real window has never been mapped.
    // The bar forwards only its bare ends, in output coordinates too.
    property real barInset: 0
    // Niri's logical output can differ from Qt's rounded screen by a
    // fraction of a pixel. Test every band against the same down event.
    property var streamSize: null
    readonly property var extent: streamSize ?? screen
    function begin(x: real, y: real, device: var, scale: real, now: double, size = null, inset = 0, id = 0): void {
        const streamed = size !== null
        streamSize = size
        barInset = inset
        puller.observed = streamed || inset > 0
        const origin = observed ? Qt.point(0, 0) : mask.origin
        const globalX = x + origin.x, globalY = y + origin.y
        if (observed || contacts === 1) {
            const start = navigation && (streamed || device?.type === PointerDevice.TouchScreen)
                ? (side || streamed ? zone : Logic.navStart(globalX, globalY, screen.width, screen.height, scale)) : null
            navZone = start === "left" || start === "right" || start === "bottom" ? start : ""
            // A top-nearer down belongs to the panel, but only the side
            // has an upward gesture. On the bar, up remains its close drag.
            topCorner = top && !navigating && navigation && !inset && Math.min(globalX, extent.width - globalX) <= Logic.lisgdEdge / scale
                ? { x: globalX, y: globalY, device, scale, now, streamed } : null
        } else topCorner = null
        if (hasPull && !(top && navigating)) puller.landed(top ? globalX : x, y, true, now)
        if (cornerPull && (ownsRight || (top && !navigating))) {
            cornerPull.reach = Logic.lisgdEdge / scale
            cornerPull.landed(x, y, true, now)
        }
        if (navigating) navigation.landed(navZone, globalX, globalY, device, scale, now, streamed, zone + id)
    }
    function move(x: real, y: real, velocity: var, now: double, id = 0): void {
        const origin = observed ? Qt.point(0, 0) : mask.origin
        const globalX = x + origin.x, globalY = y + origin.y
        if (topCorner) {
            const c = topCorner
            const dx = globalX - c.x, dy = globalY - c.y
            const up = dy <= -Logic.launcherSlop && Logic.edgeVertical(dx, dy, Logic.navLeniency)
            if (up && !navigating) {
                navZone = c.x < extent.width / 2 ? "left" : "right"
                navigation.landed(navZone, c.x, c.y, c.device, c.scale, c.now, c.streamed, zone + id)
            } else if (!up && navigating) {
                navigation.lifted(false, null, now, true)
                navZone = ""
            }
            if (Math.max(Math.abs(dx), Math.abs(dy)) >= Logic.edgeSlop) topCorner = null
        }
        if (navigating) {
            const nav = navigation.nav
            if (navigation.canRezone && extent.height - nav.y <= Logic.lisgdEdge / nav.scale)
                navigation.rezone(Logic.navCorner(nav, navZone, extent.width, globalX, globalY))
            const panel = ownsRight ? rightPull : null
            navigation.moved(globalX, globalY, !!panel?.pulling && panel.pull.at >= panel.surface.openFrom, now, zone + id)
            if (!panel) return
            const next = navigation.nav
            if (next.swipe.phase === "cancelled") return
            if (next.zone !== "right" || (next.leg && next.leg !== "left")) {
                if (panel.pulling) panel.cancel(false, true)
                return
            }
            if (next.turned && nav.leg !== "left" && next.leg === "left")
                panel.turnFrom(next.anchor.x - origin.x, next.anchor.y - origin.y, next.anchor.t)
            panel.moved(x, y, velocity, now)
            return
        }
        if (hasPull) puller.moved(top ? globalX : x, y, velocity, now)
        // Both axes accept a tie. Give controls first refusal and never
        // switch a finger already pulling a panel to the other one.
        if (cornerPull && !puller.following) cornerPull.moved(x, y, velocity, now)
    }
    function end(released: bool, point: var, now = Date.now()): void {
        const inward = navigating && navigation.lifted(released, point, now)
        if (hasPull) puller.lifted(ownsRight ? inward : released, owner === "launcher" || zone === "right" ? point : null, now)
        cornerPull?.lifted(ownsRight ? inward : released, point, now)
        if (observed || !contacts) navZone = ""
        topCorner = null
        puller.observed = false
        barInset = 0
        streamSize = null
    }

    Primitives.Fingers {
        id: all
        anchors.fill: parent
        showing: strip.visible
        property bool ignored: false
        onReset: {
            ignored = false
            strip.nativeTouch = false
            strip.nativeDrag = false
            if (strip.observed) return
            puller.reset()
            strip.cornerPull?.reset()
            if (!showing) {
                if (strip.navigating) strip.navigation?.reset()
                strip.navZone = ""
                strip.topCorner = null
            }
        }
        onLanded: (x, y, device, id) => {
            if (fingers === 1) ignored = strip.suppress || device?.type !== PointerDevice.TouchScreen
            strip.nativeTouch = !ignored && fingers === 1 && device?.type === PointerDevice.TouchScreen && !strip.navigation?.overviewOverGame
            if (strip.suppress) untap()
            if (!ignored) strip.begin(x, y, device, strip.devicePixelRatio, Date.now(), null, 0, id)
        }
        onMoved: (x, y, velocity, id) => {
            if (ignored) return
            strip.move(x, y, velocity, Date.now(), id)
            if (strip.nativeTouch && strip.navigating && strip.navigation.nav.swipe.phase === "dragging") strip.nativeDrag = true
        }
        onLifted: (released, point) => {
            if (ignored) return
            strip.end(released, point)
            strip.nativeTouch = false
            strip.nativeDrag = false
        }
        onTapped: strip.tapped()
    }
}
