// the three strips on one output share a finger count and one transient,
// input-empty window. on the right, show the bead only while workspace
// navigation owns the gesture. the center has its own direct manipulation.
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import "design" as Design
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic

PanelWindow {
    id: root

    required screen
    anchors { top: true; bottom: true; left: true; right: true }
    exclusionMode: ExclusionMode.Ignore
    color: "transparent"
    mask: Region {}
    visible: blob.active
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-edge-feedback"
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    // Show immediately, even before the first safe frame. Never photograph
    // the already-visible bead on a compositor without its own hide rule.
    Primitives.GlassBackdrop {
        id: glass
        screen: root.screen
        // A rules reload may stop updates, never cycle a mapped source.
        mapped: false
        live: Design.Compositor.feedbackLive
        Connections {
            target: root
            function onVisibleChanged() { glass.mapped = root.visible && glass.live }
        }
    }
    Primitives.NavigationBlob {
        id: blob
        backdrop: glass.mapped && glass.live ? glass.texture : null
    }

    property var nav: Logic.noNav
    // the strip keeps the contact even if a corner routes it to another edge.
    property string landedZone: ""
    property var device: null
    property bool streaming: false
    property bool overviewOverGame: false
    property var pending: null
    // a top or bar press wins in either order, even before its pull locks.
    required property bool blocked
    onBlockedChanged: if (blocked && (nav.swipe.fingers || pending)) cancel()
    signal cancelled()

    // lisgd uses the whole swipe, even when the last leg cancelled. keep
    // only the matching edges claimed until every contact has lifted.
    property var fallbacks: ({})
    signal fallbackEnded(string zone)
    function releaseFallbacks(): void {
        for (const zone in fallbacks) fallbackEnded(zone)
        fallbacks = {}
    }

    // a swipe may have focused a fullscreen window. the strips give up
    // input immediately, but the reply still owns its input-empty feedback.
    function reset(): void {
        // mapping/unmapping the native strips doesn't end an observed touch.
        if (streaming) return
        releaseFallbacks()
        stale.stop()
        if (nav.swipe.fingers) blob.reset()
        device = null
        nav = Logic.noNav
    }
    readonly property size outputSize: Qt.size(screen?.width ?? 0, screen?.height ?? 0)
    readonly property int orientation: screen?.orientation ?? 0
    onOutputSizeChanged: abandon(true)
    onOrientationChanged: abandon(true)
    function cancel(): void {
        stale.stop()
        pending = null
        nav = Logic.navCancel(nav)
        blob.retract()
        cancelled()
    }
    Timer { id: stale; onTriggered: root.cancel() }
    function expireFrom(start: double, now: double): void {
        stale.interval = Math.max(1, Logic.navTimeoutMs - (now - start))
        stale.restart()
    }
    function landed(zone: string, x: real, y: real, source: var, scale: real, now = Date.now(), observed = false): void {
        if (source?.type === PointerDevice.TouchScreen) {
            if (zone === "right" || (zone === "bottom" && (screen.width - x) * scale <= Logic.lisgdEdge)) fallbacks.right = true
            // lisgd checks TL and TR before the generic top binding.
            if (y * scale <= Logic.lisgdEdge) {
                if (zone === "right") fallbacks.topRight = true
                if (zone === "left") fallbacks.topLeft = true
            }
        }
        nav = Logic.navDown(nav, zone, x, y, now, scale)
        if (nav.swipe.fingers !== 1) {
            cancel()
            return
        }
        if (pending) blob.retract()
        pending = null
        device = source
        landedZone = zone
        streaming = observed
        if (blocked || !navigationState || (!observed && source?.type !== PointerDevice.TouchScreen)) {
            cancel()
            return
        }
        if (zone !== "right") expireFrom(nav.legTime, now)
    }
    readonly property bool canRezone: nav.swipe.fingers === 1 && nav.swipe.phase !== "cancelled" && !nav.inward
        && !nav.turned && nav.progress < 1 && Math.max(nav.peak, Math.abs(nav.pivot.x - nav.swipe.x), Math.abs(nav.pivot.y - nav.y)) <= Logic.navStartSlop
    function rezone(zone: string, now = Date.now()): void {
        if (!canRezone || zone === nav.zone) return
        if (zone !== "bottom" && zone !== "left" && zone !== "right") return
        if (landedZone !== "bottom" && zone !== "bottom" && zone !== landedZone) return
        if (blob.phase === "held") blob.reset()
        // keep the original contact and clock. the new leg must earn its own distance from the pivot.
        nav = Object.assign({}, nav, { zone, leg: null, settled: null, direction: null, peak: 0, along: 0, progress: 0, inward: false })
        if (zone === "right") stale.stop()
        else if (!stale.running) expireFrom(nav.legTime, now)
    }
    function moved(x: real, y: real, panelArmed = false, now = Date.now()): void {
        if (!nav.swipe.fingers || nav.swipe.phase === "cancelled") return
        const previous = nav.legTime
        nav = Logic.navMove(nav, x, y, now, panelArmed)
        if (nav.swipe.phase === "cancelled") {
            cancel()
            return
        }
        if (nav.zone === "right") {
            // even an off-axis pause during a center pull is not timed.
            if (!nav.leg || nav.leg === "left") {
                stale.stop()
                // Keep the glyph through a wobble, not a turn into the panel.
                const inward = nav.anchor.x - x
                if (nav.leg === "left" || (inward >= Logic.launcherSlop && inward > Math.abs(y - nav.anchor.y))) {
                    if (blob.active) blob.reset()
                    return
                }
            } else if (!stale.running || nav.legTime !== previous) expireFrom(nav.legTime, now)
        }
        if (blob.phase !== "held") {
            if (!nav.direction) return
            blob.begin(nav.zone, nav.anchor.x, nav.anchor.y)
        }
        // A queued action can change the bounds before this swipe runs.
        if (nav.direction) blob.resisted = !queue.length && Logic.niriCanNavigate(navigationState, Logic.navAction(nav.zone, nav.direction)) === false
        blob.follow(x, y, nav.direction, nav.progress)
    }
    // only a true return lets EdgePull decide whether to open the center.
    function lifted(released: bool, point: var, now = Date.now()): bool {
        if (!nav.swipe.fingers) return false
        stale.stop()
        const observed = streaming
        const result = Logic.navUp(nav, released && (observed || point?.device === device), now, point)
        nav = result.nav
        if (nav.swipe.fingers) return false
        releaseFallbacks()
        device = null
        streaming = false
        const streamBound = observed || overviewOverGame
        if (!result.action || (streamBound && queue.length >= 8)) {
            blob.retract()
            return result.inward
        }
        pending = action.createObject(root, { command: ["niri", "msg", "action", result.action],
            releasedAt: Date.now(), streamBound, fromOverview: overviewOverGame })
        queue.push(pending)
        if (queue.length === 1) dispatch()
        return false
    }

    // niri also exits 0 at the last column. wait for both the exit and
    // the corresponding change; serialize so one change can't confirm two.
    required property var navigationState
    property var queue: []
    onNavigationStateChanged: {
        if (!navigationState) {
            abandon(false)
            return
        }
        const run = queue[0]
        if (!run?.before || run.changed) return
        run.changed = confirms(run.command[3], run.before, navigationState)
        if (run.changed && run.ok) finish(run, true)
    }
    function confirms(name: string, before: var, after: var): bool {
        if (name === "toggle-overview") return typeof before.overview === "boolean" && after.overview === !before.overview
        const knownWorkspace = Number.isFinite(before.workspace) && Number.isFinite(after.workspace)
        const changedWindow = Number.isFinite(before.window) && Number.isFinite(after.window) && before.window !== after.window
        if (name.startsWith("focus-column-")) return knownWorkspace && before.workspace === after.workspace && changedWindow
        return (knownWorkspace && before.workspace !== after.workspace) || changedWindow
    }
    function streamLost(): void {
        for (const run of queue) if (run.streamBound) run.expired = true
        if (pending?.streamBound) {
            pending = null
            blob.retract()
        }
    }
    function dispatch(): void {
        const run = queue[0]
        if (!run) return
        const age = Date.now() - run.releasedAt
        if (run.expired || (run.fromOverview && !overviewOverGame) || age < 0 || age >= Logic.navTimeoutMs) {
            finish(run, false)
            return
        }
        deadline.interval = Logic.navTimeoutMs
        deadline.restart()
        run.before = navigationState
        // Predict from the layout at dispatch, but let niri decide the move.
        if (pending === run) {
            blob.resisted = Logic.niriCanNavigate(run.before, run.command[3]) === false
            if (blob.resisted) {
                blob.bump()
                pending = null
            }
        }
        run.running = true
    }
    function finish(run: var, success: bool): void {
        deadline.stop()
        queue.shift()
        if (pending === run) {
            pending = null
            if (success) blob.pop()
            else if (run.ok && !run.changed && !run.expired) blob.bump()
            else blob.retract()
        }
        run.running = false
        run.destroy()
        dispatch()
    }
    function abandon(rotated: bool): void {
        deadline.stop()
        const dropped = queue
        queue = []
        for (const run of dropped) {
            run.running = false
            run.destroy()
        }
        cancel()
        if (rotated) blob.reset()
    }
    Timer {
        id: deadline
        onTriggered: root.finish(root.queue[0], false)
    }
    Component {
        id: action
        Process {
            id: run
            required property double releasedAt
            required property bool streamBound
            required property bool fromOverview
            property bool expired: false
            property var before: null
            property bool changed: false
            property bool ok: false
            onExited: (code, status) => ok = code === 0 && status === 0
            // a failed start stops running without ever exiting.
            onRunningChanged: {
                if (running || root.queue[0] !== run) return
                if (!ok || changed) root.finish(run, ok && changed)
                else {
                    // A blocked move already recoiled. Do not hold up the
                    // next swipe for the full no-change grace period.
                    deadline.interval = Logic.niriCanNavigate(before, command[3]) === false ? 40 : 120
                    deadline.restart()
                }
            }
        }
    }
}
