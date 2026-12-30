// SoundProvider.qml
// the sound vertical's provider (verticals/sound.ts), straight from
// Quickshell.Services.Pipewire: the sinks, the default one and its audio.
// writes go to the node the vertical resolved at submission, by id.
//
// Quickshell's PwNodeAudio setters cache the new muted/volume before
// pipewire confirms, and skip a write equal to that cache. so nothing in the
// shell may set a sink's `audio`: mute/volume are written with `wpctl
// set-mute|set-volume <node id>` (argv, no shell), and then what the node
// holds is only ever what pipewire pushed. `heard` is that, as wpctl would
// say it (`told`): a held volume key costs no process here. a node whose
// channels Quickshell can't read is asked about with `wpctl get-volume`.
// after each write the node is read back every soundConfirmEveryMs up to
// soundConfirmTries times, under the request's id; sound.ts applies only when
// that readback matches, and fails "driver" when the last one (`final`)
// still doesn't.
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
//     configured: int,                     the preferred one's, or -1
//     heard: { node: int, muted: bool, volume: real } | null,   0..1 (may exceed 1)
//     confirmed: { [request]: { node: int, muted: bool, volume: real, final: bool } }
//   }
//   dispatch(request, op, target)
//     selectOutput { id, node }            → becomes the default sink
//     setMuted     { id, node, muted }     → write, then confirm under `request`
//     setVolume    { id, node, percent, unmute? } → write percent/100, then with `unmute`
//                                          unmute, never before the level took; then confirm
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

    // request id → { node, muted, volume, final }, read after its write.
    property var confirmed: ({})
    // the default node as last read: { gen, node, muted, volume } or null.
    property var heard: null

    // node object → gen. mutated inside `inventory` without notifying: it only
    // remembers which objects were already seen.
    property var gens: ({ seen: [], next: 0 })
    function genOf(n: var, live: var): int {
        const g = gens
        for (let i = 0; i < g.seen.length; i++) if (g.seen[i].o === n) { live.push(g.seen[i]); return g.seen[i].g }
        const e = { o: n, g: ++g.next }
        live.push(e)
        return e.g
    }

    // as text, which notifies only when it differs: any stream that comes or
    // goes changes `Pipewire.nodes`, and rarely anything here.
    readonly property var inventory: JSON.parse(listed)
    readonly property string listed: {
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
        const gen = d ? live.find(e => e.o === d)?.g ?? 0 : 0
        return JSON.stringify({ sinks, current: gen ? d.id : -1, configured: Pipewire.preferredDefaultAudioSink?.id ?? -1, gen })
    }
    readonly property var readback: ({
        backend: true, sinks: inventory.sinks, current: inventory.current, configured: inventory.configured,
        heard: heard?.gen === inventory.gen ? heard : null, confirmed
    })

    // ---- hearing: reread the default node when it, or Quickshell's view of it, changes.
    // what wpctl prints of it: the first channel, which isn't `audio.volume`,
    // the average, to two places. printf rounds an exact tie (only an odd eighth
    // is one) to even, toFixed up. null: not told of its channels.
    function told(d: var): var {
        const first = d?.audio && d.ready !== false ? d.audio.volumes?.[0] : undefined
        if (first === undefined) return null
        const down = Math.floor(first * 100)
        const volume = Math.abs(first * 8 % 2) === 1 ? (down + down % 2) / 100 : Number(first.toFixed(2))
        return { muted: d.audio.muted, volume }
    }
    readonly property int hearGen: inventory.gen
    readonly property var hearCue: {
        const d = Pipewire.defaultAudioSink
        return hearGen && d?.audio && d.ready !== false ? { gen: hearGen, node: d.id, muted: d.audio.muted, volume: d.audio.volume, told: told(d) } : null
    }
    Timer {
        id: retry
        property int failures: 0
        interval: Logic.soundConfirmEveryMs
        onTriggered: provider.hear()
    }
    onHearCueChanged: {
        retry.stop()
        retry.failures = 0
        if (!hearCue || heard?.gen !== hearGen) heard = null
        hear()
    }
    function hear(): void {
        if (!hearCue) return
        if (hearCue.told) { listen(hearCue.gen, hearCue.told); return }
        if (hearer.running) return
        hearer.cue = hearCue
        hearer.got = ""
        hearer.ok = false
        hearer.command = ["wpctl", "get-volume", String(hearCue.node)]
        hearer.running = true
    }
    function listen(gen: int, v: var, confirming = false): void {
        if (!hearCue || gen !== hearGen) return
        if (!v) {
            heard = null
            if (!confirming && ++retry.failures < Logic.soundConfirmTries) retry.start()
            return
        }
        retry.stop()
        retry.failures = 0
        if (heard && heard.gen === gen && heard.muted === v.muted && heard.volume === v.volume) return
        heard = { gen, node: hearCue.node, muted: v.muted, volume: v.volume }
    }
    Process {
        id: hearer
        property var cue: null
        property string got: ""
        property bool ok: false
        stdout: StdioCollector { onStreamFinished: hearer.got = text }
        onExited: (code, status) => ok = code === 0 && status === 0
        onRunningChanged: if (!running) {
            const v = ok ? Logic.soundWpctlVolume(got) : null
            // one the node has overtaken says nothing new.
            if (cue && !provider.hearCue?.told && (v || cue === provider.hearCue)) provider.listen(cue.gen, v)
            if (cue !== provider.hearCue) Qt.callLater(provider.hear)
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
            property int gen: 0
            property var write: []
            // after `write` went well: none for [].
            property var follow: []
            property int tries: 0
            // false once its request settled: output is ignored.
            property bool live: true
            // the write, then the readbacks: a nonzero exit still reads back.
            property Process writer: Process {
                command: c.write
                onExited: (code, status) => {
                    if (!c.live) return
                    if (c.follow.length > 0 && code === 0 && status === 0) c.follower.running = true
                    else c.again.start()
                }
            }
            property Process follower: Process {
                command: c.follow
                onExited: if (c.live) c.again.start()
            }
            property Process proc: Process {
                command: ["wpctl", "get-volume", String(c.node)]
                property string got: ""
                property bool ok: false
                stdout: StdioCollector { onStreamFinished: c.proc.got = text }
                onExited: (code, status) => ok = code === 0 && status === 0
                onRunningChanged: {
                    if (running) { got = ""; ok = false }
                    else provider.onConfirm(c, ok ? Logic.soundWpctlVolume(got) : null)
                }
            }
            property Timer again: Timer {
                interval: Logic.soundConfirmEveryMs
                onTriggered: {
                    if (!c.live) return
                    const v = provider.hearCue?.told ?? null
                    if (v) provider.onConfirm(c, v)
                    else c.proc.running = true
                }
            }
        }
    }

    function confirm(request: string, node: int, write: var, follow = []): void {
        const c = confirmer.createObject(provider, { request: request, node: node, gen: hearGen, write: write, follow: follow })
        const next = Object.assign({}, runs)
        next[request] = c
        runs = next
        c.writer.running = true
    }

    function onConfirm(c: var, v: var): void {
        if (!c.live) return
        c.tries += 1
        const final = c.tries >= Logic.soundConfirmTries
        if (c.gen !== hearGen) { failed(c.request, "disappeared"); return }
        listen(c.gen, v, !final)
        if (v) put(c.request, { node: c.node, muted: v.muted, volume: v.volume, final: final })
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
        else if (op === "setVolume") confirm(request, target.node, ["wpctl", "set-volume", node, (target.percent / 100).toFixed(2)],
            target.unmute ? ["wpctl", "set-mute", node, "0"] : [])
    }

    function settled(request: string): void {
        const c = runs[request]
        if (c) {
            c.live = false
            c.again.stop()
            if (c.writer.running) c.writer.running = false
            if (c.follower.running) c.follower.running = false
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
