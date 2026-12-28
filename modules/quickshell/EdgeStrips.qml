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
    // A leftward start at the very end of topRight can still pull the center.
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
        ownsRight = false
        navigation?.reset()
    }
    // keep the right finger claimed through a turn, cancellation or second touch.
    property bool ownsRight: false
    Connections {
        target: strip.navigation
        function onCancelled(): void {
            if (strip.ownsRight) puller.cancel(false)
            strip.nativeDrag = false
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
    // the horizontal strips own the corners.
    margins {
        top: strip.side ? Math.max(Logic.edgeWidth, Design.Theme.t.screenCornerRadius) : 0
        bottom: strip.margins.top
    }
    implicitWidth: side ? Logic.edgeWidth : zone === "top" ? screen.width - Logic.edgeQuarter(screen.width) * 2 : Logic.edgeQuarter(screen.width)
    implicitHeight: Logic.edgeWidth
    exclusionMode: ExclusionMode.Ignore
    color: "transparent"
    visible: mapped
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
        bezel: strip.top ? (surface ? -surface.lead : 0) : observed ? strip.screen.width : strip.width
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
    function begin(x: real, y: real, device: var, scale: real, now: double, streamed = false): void {
        puller.observed = streamed
        if (streamed || contacts === 1)
            ownsRight = zone === "right" && !!navigation && (streamed || device?.type === PointerDevice.TouchScreen)
        const origin = streamed ? Qt.point(0, 0) : mask.origin
        if (hasPull) puller.landed(x + (top ? origin.x : 0), y, true, now)
        if (cornerPull) {
            cornerPull.reach = Logic.lisgdEdge / scale
            cornerPull.landed(x, y, true, now)
            if (!streamed && device?.type !== PointerDevice.TouchScreen) cornerPull.cancel(false)
        }
        navigation?.landed(zone, x + origin.x, y + origin.y, device, scale, now, streamed)
    }
    function move(x: real, y: real, velocity: var, now: double): void {
        const origin = observed ? Qt.point(0, 0) : mask.origin
        const nav = navigation?.nav
        const previous = nav?.leg
        // Only the left strip overlaps two routes here. A short first leg
        // can still be drift; judge a correction from the last pivot.
        if (zone === "left" && navigation?.canRezone && (screen.height - nav.y) * nav.scale <= Logic.lisgdEdge) {
            const dx = x + origin.x - nav.pivot.x
            const dy = y + origin.y - nav.pivot.y
            const slop = nav.settled ? Logic.edgeSlop : Logic.launcherSlop
            if (dx >= slop && Logic.edgeVertical(dy, dx, Logic.navLeniency)) navigation.rezone("bottom")
            else if (Math.abs(dy) >= slop && Logic.edgeVertical(dx, dy, Logic.navLeniency)) navigation.rezone("left")
        }
        navigation?.moved(x + origin.x, y + origin.y, puller.pulling && puller.pull.at >= puller.surface.openFrom, now)
        if (ownsRight) {
            const next = navigation.nav
            if (next.swipe.phase === "cancelled") return
            if (next.leg && next.leg !== "left") {
                if (puller.pulling) puller.cancel(false)
                return
            }
            if (next.turned && previous !== "left" && next.leg === "left")
                puller.turnFrom(next.anchor.x - origin.x, next.anchor.y - origin.y, next.anchor.t)
        }
        if (hasPull) puller.moved(x + (top ? origin.x : 0), y, velocity, now)
        // Both axes accept a tie. Give controls first refusal and never
        // switch a finger already pulling a panel to the other one.
        if (cornerPull && !puller.following) cornerPull.moved(x, y, velocity, now)
    }
    function end(released: bool, point: var, now = Date.now()): void {
        const inward = navigation?.lifted(released, point, now)
        if (hasPull) puller.lifted(ownsRight ? inward : released, owner === "launcher" || zone === "right" ? point : null, now)
        cornerPull?.lifted(released, point, now)
        if (observed || !contacts) ownsRight = false
        puller.observed = false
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
                strip.ownsRight = false
                // the other strips can unmap while the active one stays.
                const nav = strip.navigation
                if (nav && (nav.nav.swipe.phase !== "dragging" || nav.landedZone === strip.zone)) nav.reset()
            }
        }
        onLanded: (x, y, device) => {
            if (fingers === 1) ignored = strip.suppress
            strip.nativeTouch = !ignored && fingers === 1 && device?.type === PointerDevice.TouchScreen && !strip.navigation?.overviewOverGame
            if (ignored) untap()
            else strip.begin(x, y, device, strip.devicePixelRatio, Date.now())
        }
        onMoved: (x, y, velocity) => {
            if (ignored) return
            strip.move(x, y, velocity, Date.now())
            if (strip.nativeTouch && strip.navigation?.nav.swipe.phase === "dragging") strip.nativeDrag = true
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
