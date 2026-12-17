// SoundProvider.qml
// the sound vertical's provider (verticals/sound.ts), straight from
// Quickshell.Services.Pipewire: the sinks, the default one and its audio.
// writes go to the node the vertical resolved at submission, by id.
//
// Quickshell's PwNodeAudio setters cache the new muted/volume before
// pipewire confirms, so the node's own properties can't settle a write.
// after each setMuted/setVolume the provider reads the target node back
// with `wpctl get-volume <node id>` (argv, no shell), every
// soundConfirmEveryMs up to soundConfirmTries times, under the request's id;
// sound.ts applies only when that readback matches, and fails "driver" when
// the last one (`final`) still doesn't.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback: {
//     backend: bool,                       false → unavailable ("no pipewire")
//     sinks: [{ node: int, name: string, label: string }],
//     current: int,                        default sink's node id, or -1
//     muted: bool | null, volume: real | null,   default sink, 0..1 (may exceed 1); null until bound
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

    readonly property var readback: {
        const sinks = []
        const nodes = Pipewire.nodes.values
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i]
            if (!n || !n.isSink || !n.audio || n.isStream) continue
            sinks.push({ node: n.id, name: n.name || "", label: n.nickname || n.description || n.name || "" })
        }
        const d = Pipewire.defaultAudioSink
        const bound = d && d.audio && d.ready !== false
        return {
            backend: true,
            sinks: sinks,
            current: d ? d.id : -1,
            muted: bound ? d.audio.muted : null,
            volume: bound ? d.audio.volume : null,
            confirmed: confirmed
        }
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
            property int tries: 0
            // false once its request settled: output is ignored.
            property bool live: true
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

    function confirm(request: string, node: int): void {
        const c = confirmer.createObject(provider, { request: request, node: node })
        const next = Object.assign({}, runs)
        next[request] = c
        runs = next
        c.again.start()
    }

    function onConfirmText(c: var, text: string): void {
        if (!c.live) return
        c.tries += 1
        const final = c.tries >= Logic.soundConfirmTries
        const v = Logic.soundWpctlVolume(text)
        if (v) put(c.request, { node: c.node, muted: v.muted, volume: v.volume, final: final })
        else if (final) { failed(c.request, "driver"); return }
        if (!final) c.again.start()
    }

    function dispatch(request: string, op: string, target: var): void {
        const n = target ? nodeOf(target.node) : null
        if (!n) { failed(request, "disappeared"); return }
        if (op === "selectOutput") { Pipewire.preferredDefaultAudioSink = n; return }
        if (!n.audio) { failed(request, "disappeared"); return }
        if (op === "setMuted") n.audio.muted = target.muted
        else if (op === "setVolume") n.audio.volume = target.percent / 100
        else return
        confirm(request, target.node)
    }

    function settled(request: string): void {
        const c = runs[request]
        if (c) {
            c.live = false
            c.again.stop()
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
