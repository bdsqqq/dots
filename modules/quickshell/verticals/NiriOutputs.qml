// One request per socket: don't inherit a partial reply across reads, or
// send requests on EventStream (niri stops reading that connection).
import QtQuick
import Quickshell.Io

Socket {
    id: reader
    required property int generation
    signal result(var event)
    property bool done: false

    Component.onCompleted: {
        if (path) connected = true
        else finish(null)
    }
    onConnectedChanged: {
        if (!connected) {
            finish(null)
            return
        }
        write('"Outputs"\n')
        flush()
    }
    onError: finish(null)
    readonly property Timer timeout: Timer { running: true; interval: 5000; onTriggered: reader.finish(null) }
    parser: SplitParser {
        onRead: line => {
            let raw = null
            try { raw = JSON.parse(line)?.Ok?.Outputs } catch (_) {}
            reader.finish(raw)
        }
    }

    function finish(raw): void {
        if (done) return
        done = true
        const ok = !!raw && typeof raw === "object" && !Array.isArray(raw)
        result(ok ? { kind: "read", ok: true, outputs: raw, gen: generation } : { kind: "read", ok: false, gen: generation })
        // Never tear down a QLocalSocket inside its own error callback.
        Qt.callLater(() => reader.destroy())
    }
}
