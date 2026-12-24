// SoundProvider.qml
// the sound vertical's provider (verticals/sound.ts), straight from
// Quickshell.Services.Pipewire: the sinks, the default one and its audio.
// writes go to the node the vertical resolved at submission, by id.
//
// Quickshell's PwNodeAudio setters cache the new muted/volume before
// pipewire confirms, and skip a write equal to that cache, so its
// properties neither settle a write nor show state, and a retry after a
// rejected one would never leave. mute/volume are written with
// `wpctl set-mute|set-volume <node id>` and read with `wpctl get-volume`
// (argv, no shell): `heard` is the default node's latest reading (taken
// when the default or Quickshell's view of it changes, and from every
// confirmation of it); after each write the target node is read back every
// soundConfirmEveryMs up to soundConfirmTries times, under the request's id;
// sound.ts applies only when that readback matches, and fails "driver" when
// the last one (`final`) still doesn't.
//
// each node gets a `gen` when it first shows up in Pipewire.nodes, never
// reused: a node removed and re-added under the same id and name is a new
// handle.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback: {
//     backend: bool,                       false → unavailable ("no pipewire")
//     sinks: [{ node: int, name: string, gen: int, label: string }],
//     current: int,                        default sink's node id, or -1
//     heard: { node: int, muted: bool, volume: real } | null,   wpctl; 0..1 (may exceed 1)
//     confirmed: { [request]: { node: int, muted: bool, volume: real, final: bool } }
//   }
//   dispatch(request, op, target)
//     selectOutput { id, node }            → becomes the default sink
//     setMuted     { id, node, muted }     → write, then confirm under `request`
//     setVolume    { id, node, percent }   → write percent/100, then confirm under `request`
//   settled(request)                       drop that request's confirmer and readback
//   failed(request, reason)                "disappeared" | "driver"

import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire

import "Logic.js" as Logic

Scope {
    id: provider

    signal failed(string request, string reason)

    PwObjectTracker {
        objects: [ Pipewire.defaultAudioSink ]
    }

    // request id → { node, muted, volume, final }, from wpctl only.
    property var confirmed: ({})
    // the default node as wpctl last read it: { node, muted, volume } or null.
    property var heard: null

    // node object → gen. mutated inside `readback` without notifying: it only
    // remembers which objects were already seen.
    property var gens: ({ seen: [], next: 0 })
    function genOf(n: var, live: var): int {
        const g = gens
        for (let i = 0; i < g.seen.length; i++) if (g.seen[i].o === n) { live.push(g.seen[i]); return g.seen[i].g }
        const e = { o: n, g: ++g.next }
        live.push(e)
        return e.g
    }

    readonly property var readback: {
        const sinks = []
        const live = []
        const nodes = Pipewire.nodes.values
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i]
            if (!n || !n.isSink || !n.audio || n.isStream) continue
            sinks.push({ node: n.id, name: n.name || "", gen: genOf(n, live), label: n.nickname || n.description || n.name || "" })
        }
        gens.seen = live // a removed node's entry goes; re-adding it mints a new gen.
        const d = Pipewire.defaultAudioSink
        return {
            backend: true,
            sinks: sinks,
            current: d ? d.id : -1,
            heard: heard,
            confirmed: confirmed
        }
    }

    // ---- hearing: reread the default node when it, or Quickshell's view of it, changes.
    readonly property int hearNode: Pipewire.defaultAudioSink ? Pipewire.defaultAudioSink.id : -1
    readonly property var hearCue: {
        const d = Pipewire.defaultAudioSink
        return d && d.audio && d.ready !== false ? [d.id, d.audio.muted, d.audio.volume] : null
    }
    // the node itself: another one can come up under the same id.
    readonly property var hearSink: Pipewire.defaultAudioSink
    onHearSinkChanged: { heard = null; hear() }
    // not ready: what was heard says nothing of it any more.
    onHearCueChanged: { if (hearCue === null) heard = null; else hear() }
    property bool hearAgain: false
    function hear(): void {
        if (hearNode < 0 || hearCue === null) return
        if (hearer.running) { hearAgain = true; return }
        hearer.node = hearNode
        hearer.command = ["wpctl", "get-volume", String(hearNode)]
        hearer.running = true
    }
    function heardText(node: int, text: string): void {
        const v = Logic.soundWpctlVolume(text)
        if (!v || node !== hearNode || hearCue === null) return
        if (heard && heard.node === node && heard.muted === v.muted && heard.volume === v.volume) return
        heard = { node: node, muted: v.muted, volume: v.volume }
    }
    Process {
        id: hearer
        property int node: -1
        stdout: StdioCollector {
            onStreamFinished: provider.heardText(hearer.node, text)
        }
        onExited: if (provider.hearAgain) { provider.hearAgain = false; Qt.callLater(provider.hear) }
    }

    function nodeOf(id: int): var {
        const nodes = Pipewire.nodes.values
        for (let i = 0; i < nodes.length; i++) if (nodes[i] && nodes[i].id === id) return nodes[i]
        return null
    }

    function put(request: string, value: var): void {
        const cur = confirmed[request]
        if (value === undefined ? !(request in confirmed) : JSON.stringify(cur) === JSON.stringify(value)) return
        const next = Object.assign({}, confirmed)
        if (value === undefined) delete next[request]
        else next[request] = value
        confirmed = next
    }

    // ---- confirmers: one per write request, created at dispatch, gone on settlement.
    property var runs: ({}) // request id → confirmer
    property Component confirmer: Component {
        QtObject {
            id: c
            property string request: ""
            property int node: -1
            property var write: []
            property int tries: 0
            // false once its request settled: output is ignored.
            property bool live: true
            // the write, then the readbacks: a nonzero exit still reads back.
            property Process writer: Process {
                command: c.write
                onExited: if (c.live) c.again.start()
            }
            property Process proc: Process {
                command: ["wpctl", "get-volume", String(c.node)]
                stdout: StdioCollector {
                    onStreamFinished: provider.onConfirmText(c, text)
                }
            }
            property Timer again: Timer {
                interval: Logic.soundConfirmEveryMs
                onTriggered: if (c.live) c.proc.running = true
            }
        }
    }

    function confirm(request: string, node: int, write: var): void {
        const c = confirmer.createObject(provider, { request: request, node: node, write: write })
        const next = Object.assign({}, runs)
        next[request] = c
        runs = next
        c.writer.running = true
    }

    function onConfirmText(c: var, text: string): void {
        if (!c.live) return
        c.tries += 1
        const final = c.tries >= Logic.soundConfirmTries
        const v = Logic.soundWpctlVolume(text)
        if (v) { put(c.request, { node: c.node, muted: v.muted, volume: v.volume, final: final }); heardText(c.node, text) }
        else if (final) { failed(c.request, "driver"); return }
        if (!final) c.again.start()
    }

    function dispatch(request: string, op: string, target: var): void {
        const n = target ? nodeOf(target.node) : null
        if (!n) { failed(request, "disappeared"); return }
        if (op === "selectOutput") { Pipewire.preferredDefaultAudioSink = n; return }
        if (!n.audio) { failed(request, "disappeared"); return }
        // a volume replaces the one before it (sound.ts): never two writers.
        for (const r of Object.keys(runs)) settled(r)
        const node = String(target.node)
        if (op === "setMuted") confirm(request, target.node, ["wpctl", "set-mute", node, target.muted ? "1" : "0"])
        else if (op === "setVolume") confirm(request, target.node, ["wpctl", "set-volume", node, (target.percent / 100).toFixed(2)])
    }

    function settled(request: string): void {
        const c = runs[request]
        if (c) {
            c.live = false
            c.again.stop()
            if (c.writer.running) c.writer.running = false
            if (c.proc.running) c.proc.running = false
            const next = Object.assign({}, runs)
            delete next[request]
            runs = next
            Qt.callLater(() => c.destroy())
        }
        // settlement can run inside `readback`'s own evaluation: clear after it.
        Qt.callLater(() => provider.put(request, undefined))
    }
}
