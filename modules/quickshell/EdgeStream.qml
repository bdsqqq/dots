// a second socket: EventStream is public and replays state. touches do neither.
import QtQuick
import Quickshell
import Quickshell.Io
import "primitives/FrameLogic.js" as Logic

QtObject {
    id: root

    required property bool enabled
    required property bool busy
    required property var stripFor
    property bool ready: false
    signal disconnected()

    property var contact: null
    property double lastSeq: -1
    // Wayland and the socket can deliver the second touchdown in either
    // order. wait for both niri's all-up and the last local lift.
    property double blockedSeq: -1
    property bool overlap: false
    readonly property bool conflict: blockedSeq >= 0 || overlap
    // a window can lose the lift of a finger. one that has been on the shell for
    // this long stops no pull from niri.
    readonly property int staleMs: 10000
    property double busySince: 0
    onBusyChanged: {
        busySince = busy ? Date.now() : 0
        if (!busy) overlap = false
        else if (contact || blockedSeq >= 0) {
            overlap = true
            cancel()
        }
    }

    // a 180° turn needn't change the dimensions.
    readonly property var outputs: enabled ? Quickshell.screens.map(s =>
        [s.name, s.width, s.height, s.orientation, s.devicePixelRatio]) : []
    onOutputsChanged: cancel()

    function cancel(): void {
        const c = contact
        contact = null
        c?.strip?.end(false, null)
    }

    // why niri kept the last edge touch to itself. one event per reason and
    // minute until a touch comes through: a game may refuse many.
    property string refusal: ""
    property double refusedAt: 0
    function refused(reason): void {
        const now = Date.now()
        if (typeof reason !== "string" || (reason === refusal && now - refusedAt < 60000)) return
        refusal = reason
        refusedAt = now
        try { Logic.recordEvent("edge.pull", "interactive", "skipped", 0, { trigger: "stream", reasonCode: reason }) }
        catch (e) { console.warn("edge stream: no event: " + e) }
    }

    function accept(e): void {
        if (e?.phase === "refused") {
            refused(e.reason)
            return
        }
        if (!Number.isSafeInteger(e?.seq) || e.seq < 0) {
            drop()
            return
        }
        if (e.phase === "blocked") {
            if (e.seq !== lastSeq) return
            blockedSeq = e.seq
            if (busy) overlap = true
            cancel()
            return
        }
        if (e.phase === "clear") {
            if (e.seq === blockedSeq) blockedSeq = -1
            return
        }
        if (!Number.isSafeInteger(e.timeMs) || e.timeMs < 0
            || typeof e.output !== "string" || !e.output || !Number.isFinite(e.x) || !Number.isFinite(e.y)
            || !Number.isFinite(e.scale) || e.scale <= 0 || !Number.isFinite(e.width) || e.width <= 0
            || !Number.isFinite(e.height) || e.height <= 0) {
            drop()
            return
        }
        const c = contact
        if (e.phase === "down") {
            refusal = ""
            const fresh = e.seq > lastSeq
            lastSeq = Math.max(lastSeq, e.seq)
            // niri sends no new touch while it still blocks an older one.
            if (fresh) blockedSeq = -1
            const stale = busy && Date.now() - busySince >= staleMs
            if (fresh && stale) overlap = false
            if (c || !fresh || (busy && !stale) || conflict) {
                cancel()
                return
            }
            const strip = stripFor(e)
            if (!strip) return
            const start = Date.now()
            contact = { strip, down: e, last: e.timeMs, start }
            strip.begin(e.x, e.y, null, e.scale, start, Qt.size(e.width, e.height))
            return
        }
        if (!c) return
        const d = c.down
        if (!c.strip || c.strip !== stripFor(d) || e.seq !== d.seq || e.timeMs < c.last
            || e.output !== d.output || e.width !== d.width || e.height !== d.height || e.scale !== d.scale
            || (e.phase !== "move" && e.phase !== "up")) {
            cancel()
            return
        }
        // preserve sample spacing even when mapping a window batched the reads.
        const now = c.start + (e.timeMs - d.timeMs)
        c.last = e.timeMs
        if (e.phase === "move") c.strip.move(e.x, e.y, null, now)
        else {
            contact = null
            c.strip.end(true, null, now)
        }
    }

    property bool started: false
    readonly property bool wanted: started && enabled && socket.path !== ""
    Component.onCompleted: started = true
    onWantedChanged: if (wanted) connectSocket(); else drop()
    property int delay: 0
    property bool supported: false
    property string tail: ""
    function connectSocket(): void {
        handshake.restart()
        socket.connected = true
    }
    function drop(): void {
        handshake.stop()
        tail = ""
        blockedSeq = -1
        cancel()
        if (ready) {
            ready = false
            disconnected()
        }
        if (!wanted) retry.stop()
        else if (!retry.running) {
            // lock closes the stream without an unlock event. a compositor
            // that has served us before should recover promptly afterwards.
            delay = Math.min(Logic.reconnectDelay(delay), supported ? 1000 : 30000)
            retry.interval = delay
            retry.start()
        }
        // never destroy the underlying QLocalSocket inside its own error callback.
        if (socket.connected) Qt.callLater(closeSocket)
    }
    function closeSocket(): void {
        if (socket.connected) socket.connected = false
    }
    readonly property Timer retry: Timer { onTriggered: root.connectSocket() }
    readonly property Timer handshake: Timer { interval: 3000; onTriggered: root.drop() }

    // split raw chunks here so an unterminated record can't grow forever
    // or be completed by the next connection. never log the payload.
    function read(chunk: string): void {
        if (!wanted || !socket.connected || retry.running) return
        const data = tail + chunk
        if (data.length > 65536) {
            drop()
            return
        }
        const lines = data.split("\n")
        tail = lines.pop()
        if (tail.length > 1024 || lines.length > 256) {
            drop()
            return
        }
        for (const line of lines) {
            let e
            try { if (line.length <= 1024) e = JSON.parse(line) } catch (_) {}
            if (!e || e.Err !== undefined || (!ready && e.Ok !== "Handled")) {
                drop()
                return
            }
            if (!ready) {
                handshake.stop()
                lastSeq = -1
                delay = 0
                supported = true
                ready = true
            } else {
                accept(e)
                if (!ready) return
            }
        }
    }

    readonly property Socket socket: Socket {
        path: Quickshell.env("NIRI_SOCKET")
        onConnectedChanged: {
            if (!connected || !root.wanted) {
                root.drop()
                return
            }
            write(JSON.stringify("ShellEdgeStream") + "\n")
            flush()
        }
        onError: root.drop()
        parser: SplitParser {
            splitMarker: ""
            onRead: data => root.read(data)
        }
    }
}
