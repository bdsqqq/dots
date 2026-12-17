import QtQuick
import "design" as Design
import "primitives/FrameLogic.js" as Logic
import Quickshell
import Quickshell.Io

// niri's workspaces and windows from its event stream, enough to tell which
// outputs a fullscreen window covers (primitives/niri.ts activeTiles). niri's
// IPC has no fullscreen flag: the active window of an output's active
// workspace counts when its tile covers that output's current logical size.
//
// fullscreenOn(screen) - binds per output; reevaluates on niri events and on
//   the screen's size

QtObject {
    id: root

    property int barHeight: Design.Theme.t.barHeight

    property var _model: Logic.emptyNiriModel()
    // output name -> [w, h]; reassigned (not mutated) so bindings update.
    property var tiles: ({})

    function fullscreenOn(screen): bool {
        if (!screen) return false
        return Logic.coversOutput(tiles[screen.name], screen.width, screen.height)
    }

    property Socket _socket: Socket {
        id: niriSocket
        path: Quickshell.env("NIRI_SOCKET")
        connected: false

        onConnectedChanged: {
            if (connected) {
                write(JSON.stringify("EventStream") + "\n")
                flush()
            }
        }

        parser: SplitParser {
            onRead: data => {
                let parsed
                try {
                    parsed = JSON.parse(data.trim())
                } catch (e) {
                    console.error("NiriState: parse error", e)
                    return
                }
                if (!Logic.applyNiriEvent(root._model, parsed)) return
                const next = Logic.activeTiles(root._model)
                if (JSON.stringify(next) !== JSON.stringify(root.tiles)) root.tiles = next
            }
        }
    }

    Component.onCompleted: {
        niriSocket.connected = true
    }
}
