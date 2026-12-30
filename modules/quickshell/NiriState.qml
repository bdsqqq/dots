import QtQuick
import "design" as Design
import "primitives/FrameLogic.js" as Logic
import Quickshell
import Quickshell.Io

// niri's workspaces and windows from its event stream, enough to tell which
// outputs a fullscreen window covers (primitives/niri.ts tilesInView). niri's
// IPC has no fullscreen flag: a window counts when its tile covers the
// output's current logical size, so one maximized to the edges does too.
//
// fullscreenOn(screen) - the active window covers it. binds per output; reevaluates on niri events and on
//   the screen's size. keeps its last answer while the event stream is down
//   (it reconnects with backoff)
// clearOn(screen) - surely no fullscreen window there, active or not: false too
//   when not `ready`, or when niri's answer is ambiguous
// @prop ready - read-only: connected and the replay is in. before, a false
//   from fullscreenOn only means nothing is known

QtObject {
    id: root

    property var compositor: null
    property int barHeight: Design.Theme.t.barHeight

    property var _model: Logic.emptyNiriModel()
    property var workspaceRows: []
    // output name -> its tiles in view; reassigned (not mutated) so bindings update.
    property var tiles: ({})
    // the output of niri's focused workspace ("" until the stream says).
    property string focusedOutput: ""
    // the app id of the active window there.
    property string activeApp: ""
    property bool ready: false
    property var _navigation: null
    readonly property var navigationState: ready ? _navigation : null
    // niri's monitors are powered; null while the stream is down or never said.
    property var monitorsOn: null

    function fullscreenOn(screen): bool {
        if (!screen) return false
        return Logic.coversOutput(tiles[screen.name], screen.width, screen.height)
    }
    function clearOn(screen): bool {
        return ready && !!screen && Logic.clearOutput(tiles[screen.name], screen.width, screen.height)
    }

    function focusWorkspace(id): void {
        _focusRequest.createObject(root, { workspaceId: id })
    }

    // EventStream stops reading requests. Use the same path, a fresh connection per tap.
    readonly property Component _focusRequest: Component {
        Socket {
            id: request
            required property double workspaceId
            property bool done: false
            path: niriSocket.path
            Component.onCompleted: {
                if (path) connected = true
                else finish("NIRI_SOCKET unavailable")
            }
            onConnectedChanged: {
                if (!connected) {
                    finish("disconnected")
                    return
                }
                write(JSON.stringify({ Action: { FocusWorkspace: { reference: { Id: workspaceId } } } }) + "\n")
                flush()
            }
            onError: error => finish("socket error " + error)
            readonly property Timer timeout: Timer { running: true; interval: 5000; onTriggered: request.finish("timeout") }
            parser: SplitParser {
                onRead: line => {
                    let reply
                    try { reply = JSON.parse(line) } catch (_) {}
                    request.finish(reply?.Ok === "Handled" ? null : reply?.Err ?? "invalid reply")
                }
            }
            function finish(reason): void {
                if (done) return
                done = true
                if (reason !== null) console.warn("NiriState: focus workspace", workspaceId, reason)
                Qt.callLater(() => request.destroy())
            }
        }
    }

    property Socket _socket: Socket {
        id: niriSocket
        path: Quickshell.env("NIRI_SOCKET")
        connected: false

        // niri drops slow readers and quickshell's Socket doesn't reconnect:
        // retry with backoff (no timer while connected). the stream replays
        // workspaces and windows on connect, so the model starts over.
        onConnectedChanged: {
            if (root.compositor) root.compositor.streamUp = connected
            root.ready = false
            root.monitorsOn = null
            if (!connected) {
                root.retry()
                return
            }
            reconnect.stop()
            root._retryMs = 0
            root._model = Logic.emptyNiriModel()
            write(JSON.stringify("EventStream") + "\n")
            flush()
        }
        onError: if (!connected) root.retry()

        parser: SplitParser {
            onRead: data => {
                let parsed
                try {
                    parsed = JSON.parse(data.trim())
                } catch (e) {
                    console.error("NiriState: parse error", e)
                    return
                }
                if (parsed?.ConfigLoaded) root.compositor?.configEvent()
                const covers = Logic.applyNiriEvent(root._model, parsed)
                root.monitorsOn = root._model.monitorsOn
                if (!covers && !parsed.OverviewOpenedOrClosed) return
                const navigation = Logic.niriNavigation(root._model, root._navigation)
                if (navigation !== root._navigation) root._navigation = navigation
                if (!covers) return
                const focus = Logic.focusedOutput(root._model)
                if (focus !== root.focusedOutput) root.focusedOutput = focus
                root.activeApp = Logic.activeApp(root._model)
                const next = Logic.tilesInView(root._model)
                if (JSON.stringify(next) !== JSON.stringify(root.tiles)) root.tiles = next
                root.ready = Logic.niriReplayed(root._model)
                // EventStream is one-way. applyNiriEvent already tracks activation per output.
                if (parsed.WorkspacesChanged || parsed.WorkspaceActivated)
                    root.workspaceRows = Object.values(root._model.workspaces)
            }
        }
    }

    property int _retryMs: 0
    function retry(): void {
        if (!niriSocket.path || reconnect.running) return
        _retryMs = Logic.reconnectDelay(_retryMs)
        reconnect.interval = _retryMs
        reconnect.start()
    }

    property Timer _reconnect: Timer {
        id: reconnect
        onTriggered: niriSocket.connected = true
    }

    Component.onCompleted: {
        niriSocket.connected = true
    }
}
