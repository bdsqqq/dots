// the three strips on one output share a finger count and one transient,
// input-empty window. the right edge waits for the axis lock before painting:
// an inward pull gets the notification center instead, never both.
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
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

    Primitives.NavigationBlob { id: blob }

    property var nav: Logic.noNav
    property var device: null
    property var pending: null
    // a top or bar press wins in either order, even before its pull locks.
    required property bool blocked
    onBlockedChanged: if (blocked && (nav.swipe.fingers || pending)) cancel()
    readonly property bool following: nav.direction !== null
    signal dispatched()

    // a swipe may have focused a fullscreen window. the strips give up
    // input immediately, but the reply still owns its input-empty feedback.
    function reset(): void {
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
    }
    Timer {
        id: stale
        interval: Logic.navTimeoutMs
        onTriggered: root.cancel()
    }
    function landed(zone: string, x: real, y: real, source: var, scale: real): void {
        nav = Logic.navDown(nav, zone, x, y, Date.now(), scale)
        if (nav.swipe.fingers !== 1) {
            cancel()
            return
        }
        if (pending) blob.retract()
        pending = null
        device = source
        if (blocked || !navigationState || source?.type !== PointerDevice.TouchScreen) {
            cancel()
            return
        }
        stale.restart()
        if (zone !== "right") blob.begin(zone, x, y)
    }
    function moved(x: real, y: real): void {
        if (!stale.running) return
        const wasFollowing = following
        nav = Logic.navMove(nav, x, y, Date.now())
        if (nav.swipe.phase === "cancelled") {
            cancel()
            return
        }
        if (nav.zone === "right" && !wasFollowing) {
            if (!following) return
            blob.begin(nav.zone, nav.swipe.x, nav.y)
        }
        blob.follow(x, y, nav.direction, nav.progress)
    }
    function lifted(released: bool, point: var): void {
        if (!nav.swipe.fingers) return
        stale.stop()
        const result = Logic.navUp(nav, released && point?.device === device, Date.now(), point)
        nav = result.nav
        if (nav.swipe.fingers) return
        device = null
        if (!result.action) {
            blob.retract()
            return
        }
        dispatched()
        pending = action.createObject(root, { command: ["niri", "msg", "action", result.action], releasedAt: Date.now() })
        queue.push(pending)
        if (queue.length === 1) dispatch()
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
    function dispatch(): void {
        const run = queue[0]
        if (!run) return
        const age = Date.now() - run.releasedAt
        if (age < 0 || age >= Logic.navTimeoutMs) {
            finish(run, false)
            return
        }
        deadline.interval = Logic.navTimeoutMs
        deadline.restart()
        run.before = navigationState
        run.running = true
    }
    function finish(run: var, success: bool): void {
        deadline.stop()
        queue.shift()
        if (pending === run) {
            pending = null
            if (success) blob.pop()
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
            property var before: null
            property bool changed: false
            property bool ok: false
            onExited: (code, status) => ok = code === 0 && status === 0
            // a failed start stops running without ever exiting.
            onRunningChanged: {
                if (running || root.queue[0] !== run) return
                if (!ok || changed) root.finish(run, ok && changed)
                else {
                    deadline.interval = 400
                    deadline.restart()
                }
            }
        }
    }
}
