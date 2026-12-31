// the three strips on one output share a finger count and one transient,
// input-empty window. the bead shows when the launcher's drop would, and the
// finger has it until it lifts. only a pull in from the right has none: that
// is the center's, which follows the finger itself.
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
        width: root.outputSize.width
        height: root.outputSize.height
        backdrop: glass.mapped && glass.live ? glass.texture : null
    }

    property var nav: Logic.noNav
    // its event, from contact on: { run, zone, mine }. `mine`: null until it is
    // more than a touch, false while it pulls the center, whose EdgePull tells.
    property var gesture: null
    onNavChanged: {
        const way = nav.direction ?? nav.leg
        if (!gesture || nav.swipe.fingers !== 1 || way === null) return
        gesture.zone = nav.zone
        gesture.mine = nav.zone !== "right" || way !== "left"
    }
    function tell(outcome: string, reason: string): void {
        const g = gesture
        gesture = null
        // the strips have more to do after this, whatever becomes of the event.
        try {
            if (g?.mine) g.run.finish(outcome, { zone: g.zone, reasonCode: reason })
            else g?.run.drop()
        } catch (e) { console.warn("navigation: no event: " + e) }
    }
    // the strip keeps the contact even if a corner routes it to another edge.
    property string landedZone: ""
    property var device: null
    property bool streaming: false
    property bool overviewOverGame: false
    // a top or bar press wins in either order, even before its pull locks.
    required property bool blocked
    onBlockedChanged: if (blocked && nav.swipe.fingers) cancel()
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
        hold.stop()
        if (nav.swipe.fingers) blob.reset()
        device = null
        nav = Logic.noNav
        tell("skipped", "cancelled")
    }
    readonly property size outputSize: Qt.size(screen?.width ?? 0, screen?.height ?? 0)
    readonly property int orientation: screen?.orientation ?? 0
    onOutputSizeChanged: abandon(true)
    onOrientationChanged: abandon(true)
    function cancel(): void {
        hold.stop()
        nav = Logic.navCancel(nav)
        blob.retract()
        cancelled()
        tell("skipped", "cancelled")
    }
    // where the finger is. a rest on the edge shows a bead, too.
    property point finger
    // a second finger on the same edge can take over the bead and stretch it on. it is
    // only the bead's: the action went with the first finger's swipe, as nobody can say
    // whose it would be. a third ends it, long before a hand of four or five is niri's.
    readonly property bool shared: nav.swipe.phase === "cancelled" && blob.phase === "held"
    // where each finger is, and how far each has gone since the bead last moved.
    property var points: ({})
    property var steps: ({})
    function share(): void {
        hold.stop()
        steps = {}
        nav = Logic.navCancel(nav)
        blob.follow(finger.x, finger.y, null, false)
        cancelled()
        tell("skipped", "cancelled")
    }
    // the bead goes along with the finger that went furthest: one that holds is never quite still.
    function step(): void {
        const all = Object.values(steps)
        steps = {}
        if (!shared || !all.length) return
        const most = all.reduce((a, b) => Math.hypot(b.x, b.y) > Math.hypot(a.x, a.y) ? b : a)
        finger = Qt.point(finger.x + most.x, finger.y + most.y)
        blob.follow(finger.x, finger.y, null, false)
    }
    Timer { id: hold; interval: Logic.edgeHoldMs; onTriggered: root.show() }
    function show(): void {
        hold.stop()
        // turned out of the center's pull, it comes out where the finger turned.
        if (nav.turned) blob.begin(nav.zone, nav.anchor.x, nav.anchor.y)
        else blob.begin(nav.zone, nav.swipe.x, nav.y)
        blob.follow(finger.x, finger.y, null, false)
        // more than a touch.
        if (gesture) gesture.mine = gesture.mine ?? true
    }
    function landed(zone: string, x: real, y: real, source: var, scale: real, now = Date.now(), observed = false, id = ""): void {
        step()
        points[id] = Qt.point(x, y)
        if (source?.type === PointerDevice.TouchScreen) {
            if (zone === "right" || (zone === "bottom" && (screen.width - x) * scale <= Logic.lisgdEdge)) fallbacks.right = true
            // lisgd checks TL and TR before the generic top binding.
            if (y * scale <= Logic.lisgdEdge) {
                if (zone === "right") fallbacks.topRight = true
                if (zone === "left") fallbacks.topLeft = true
            }
        }
        nav = Logic.navDown(nav, zone, x, y, now, scale, screen.height)
        if (nav.swipe.fingers !== 1) {
            if (nav.swipe.fingers === 2 && blob.phase === "held" && zone === landedZone && !blocked && !streaming && !observed) share()
            else cancel()
            return
        }
        device = source
        landedZone = zone
        streaming = observed
        if (blocked || !navigationState || (!observed && source?.type !== PointerDevice.TouchScreen)) {
            cancel()
            return
        }
        finger = Qt.point(x, y)
        hold.restart()
        try { gesture = { run: Logic.beginEvent("workspace.gesture", "interactive", {}, Date.now() - now), zone: zone, mine: null } }
        catch (e) { console.warn("navigation: no event: " + e) }
        if (blob.catches(zone, x, y)) show()
    }
    readonly property bool canRezone: nav.swipe.fingers === 1 && nav.swipe.phase !== "cancelled" && !nav.inward
        && !nav.turned && nav.progress < 1 && Math.max(nav.peak, Math.abs(nav.pivot.x - nav.swipe.x), Math.abs(nav.pivot.y - nav.y)) <= Logic.navStartSlop
    function rezone(zone: string): void {
        if (!canRezone || zone === nav.zone) return
        if (zone !== "bottom" && zone !== "left" && zone !== "right") return
        if (landedZone !== "bottom" && zone !== "bottom" && zone !== landedZone) return
        // keep the original contact. the new leg must earn its own distance from the pivot.
        nav = Object.assign({}, nav, { zone, leg: null, settled: null, direction: null, peak: 0, along: 0, progress: 0, full: false, inward: false })
        if (blob.phase === "held") show()
    }
    function moved(x: real, y: real, panelArmed = false, now = Date.now(), id = ""): void {
        const was = points[id]
        points[id] = Qt.point(x, y)
        if (shared && was) {
            steps[id] = Qt.point((steps[id]?.x ?? 0) + x - was.x, (steps[id]?.y ?? 0) + y - was.y)
            // fingers that move at once come one by one.
            Qt.callLater(step)
        }
        if (!nav.swipe.fingers || nav.swipe.phase === "cancelled") return
        nav = Logic.navMove(nav, x, y, now, panelArmed)
        finger = Qt.point(x, y)
        // the center's: a bead that is out makes way, and none comes out.
        if (nav.zone === "right" && nav.leg === "left") {
            hold.stop()
            blob.retract(true)
            return
        }
        if (blob.phase !== "held") {
            // on the right it may still be the center's: only a rest shows it sooner.
            if (nav.zone === "right" && nav.swipe.x - x >= Logic.launcherSlop) hold.restart()
            if (!nav.direction && (nav.zone === "right" || Math.max(Math.abs(x - nav.swipe.x), Math.abs(y - nav.y)) < Logic.launcherSlop)) return
            show()
        }
        blob.follow(x, y, nav.direction, nav.full)
    }
    // only a true return lets EdgePull decide whether to open the center.
    // `handed`: the finger goes on as a pull, which tells of it.
    function lifted(released: bool, point: var, now = Date.now(), handed = false): bool {
        if (!nav.swipe.fingers) return false
        step()
        hold.stop()
        const observed = streaming
        const result = Logic.navUp(nav, released && (observed || point?.device === device), now, point)
        nav = result.nav
        if (nav.swipe.fingers) return false
        releaseFallbacks()
        points = {}
        device = null
        streaming = false
        const streamBound = observed || overviewOverGame
        blob.retract()
        if (!result.action || (streamBound && queue.length >= 8)) {
            if (gesture && (handed || result.inward)) gesture.mine = false
            tell("skipped", result.action ? "queue_full" : "incomplete")
            return result.inward
        }
        queue.push(action.createObject(root, { command: ["niri", "msg", "action", result.action],
            releasedAt: Date.now(), gesture: gesture, streamBound, fromOverview: overviewOverGame }))
        gesture = null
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
        run.running = true
    }
    function report(run: var, outcome: string, reason: string): void {
        run.gesture?.run.finish(outcome, { zone: run.gesture.zone, action: run.command[3], reasonCode: reason })
    }
    function finish(run: var, success: bool): void {
        deadline.stop()
        queue.shift()
        run.running = false
        run.destroy()
        dispatch()
        report(run, success ? "succeeded" : run.ok && !run.changed && !run.expired ? "skipped" : "failed",
            success ? "" : run.expired ? "stream_lost" : run.before === null ? "stale" : run.ok ? "blocked" : "command_failed")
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
        for (const run of dropped) report(run, "skipped", rotated ? "screen_changed" : "stream_lost")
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
            required property var gesture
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
