// MicProvider.qml
// the mic vertical's provider (mic.ts): the inputs and the default one from
// Quickshell.Services.Pipewire, its mute from wpctl. like SoundProvider.qml,
// and for its reasons: Quickshell's audio properties cache what was asked for
// before pipewire confirms, so they only cue a reread (`heard`), and a mute is
// written with `wpctl set-mute <node id>` and read back under the request's id.
//
// unlike the sink's volume, a reading that fails is forgotten: `heard` goes
// null and, after the last retry, `unread` says so. a mute that can't be
// confirmed must not show. the input's volume is no cue: apps adjust it all
// the time (automatic gain).
//
// nothing runs at rest: wpctl starts when the default input or its mute
// changes, or for a request.
//
// @prop registry - Registry.qml: other verticals' state and `invoke`
//
//   dispatch(request, op, target)
//     setMuted    { id, node, muted }   → write, then confirm under `request`
//     selectInput { id, node }          → becomes the default source
//   settled(request)                    drop that request's confirmer and readback
//   failed(request, reason)             "disappeared" | "driver"

import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire

import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    // a default that isn't an input doesn't count: without a microphone the
    // session manager may name a speaker's monitor, and muting that would
    // mute the speaker.
    readonly property var source: {
        const d = Pipewire.ready ? Pipewire.defaultAudioSource : null
        return d && isInput(d) ? d : null
    }
    function isInput(n: var): bool {
        return n !== null && n !== undefined && !n.isSink && !n.isStream && n.audio !== null
    }
    PwObjectTracker { objects: provider.source ? [provider.source] : [] }

    property var confirmed: ({})
    property var heard: null
    property bool unread: false

    // node object → gen, as in SoundProvider.qml: mutated without notifying.
    property var gens: ({ seen: [], next: 0 })
    readonly property var readback: {
        const sources = []
        const live = []
        const g = gens
        const nodes = Pipewire.nodes.values
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i]
            if (!isInput(n)) continue
            let e = g.seen.find(x => x.o === n)
            if (!e) e = { o: n, g: ++g.next }
            live.push(e)
            sources.push({ node: n.id, name: n.name || "", gen: e.g, label: n.nickname || n.description || n.name || "" })
        }
        g.seen = live
        return {
            backend: Pipewire.ready,
            sources: sources,
            current: source ? source.id : -1,
            heard: heard,
            unread: unread,
            confirmed: confirmed
        }
    }

    // ---- hearing: reread the default input when it, or its mute, changes.
    readonly property int hearNode: source ? source.id : -1
    readonly property var hearCue: source ? [source, source.ready, source.audio.muted] : null
    onHearCueChanged: { hearTries = 0; hear() }
    onSourceChanged: { heard = null; unread = false }
    property bool hearAgain: false
    property int hearTries: 0
    function hear(): void {
        hearRetry.stop()
        if (hearNode < 0) return
        if (hearer.running) { hearAgain = true; return }
        hearer.of = source
        hearer.command = ["wpctl", "get-volume", String(hearNode)]
        hearer.running = true
    }
    function heardText(of: var, text: string): void {
        if (of !== source || !source) return
        const v = Logic.soundWpctlVolume(text)
        if (v) {
            hearTries = 0
            unread = false
            if (!heard || heard.node !== of.id || heard.muted !== v.muted) heard = { node: of.id, muted: v.muted }
            return
        }
        heard = null
        hearTries += 1
        if (hearTries < Logic.soundConfirmTries) hearRetry.start()
        else unread = true
    }
    Timer {
        id: hearRetry
        interval: Logic.soundConfirmEveryMs
        onTriggered: provider.hear()
    }
    Process {
        id: hearer
        property var of: null
        stdout: StdioCollector {
            // a newer cue is waiting: this reading is already old.
            onStreamFinished: if (!provider.hearAgain) provider.heardText(hearer.of, text)
        }
        onExited: if (provider.hearAgain) { provider.hearAgain = false; Qt.callLater(provider.hear) }
    }

    // ---- confirmers: one per write, created at dispatch, gone on settlement.
    property var runs: ({}) // request id → confirmer
    property Component confirmer: Component {
        QtObject {
            id: c
            property string request: ""
            property var of: null
            property int node: -1
            property bool muted: false
            property int tries: 0
            // false once its request settled: output is ignored.
            property bool live: true
            // a nonzero exit still reads back.
            property Process writer: Process {
                command: ["wpctl", "set-mute", String(c.node), c.muted ? "1" : "0"]
                onExited: if (c.live) c.again.start()
            }
            property Process reader: Process {
                command: ["wpctl", "get-volume", String(c.node)]
                stdout: StdioCollector {
                    onStreamFinished: provider.confirmText(c, text)
                }
            }
            property Timer again: Timer {
                interval: c.tries === 0 ? 30 : Logic.soundConfirmEveryMs
                onTriggered: if (c.live) c.reader.running = true
            }
        }
    }
    function put(request: string, value: var): void {
        if (value === undefined && !(request in confirmed)) return
        const next = Object.assign({}, confirmed)
        if (value === undefined) delete next[request]
        else next[request] = value
        confirmed = next
    }
    function confirmText(c: var, text: string): void {
        if (!c.live) return
        c.tries += 1
        const final = c.tries >= Logic.soundConfirmTries
        const v = Logic.soundWpctlVolume(text)
        // the shown state first, so it already agrees when the request applies.
        if (v) {
            heardText(c.of, text)
            put(c.request, { node: c.node, muted: v.muted, final: final })
        } else if (final) {
            failed(c.request, "driver")
        }
        if (c.live && !final) c.again.start()
    }

    function dispatch(request: string, op: string, target: var): void {
        // the readback the op was checked against lists this very object, so
        // its id can't have been recycled in between.
        const e = target ? gens.seen.find(x => x.o && x.o.id === target.node) : null
        const n = e ? e.o : null
        if (!isInput(n) || Logic.sourceId(n.id, n.name || "", e.g) !== target.id) { failed(request, "disappeared"); return }
        if (op === "selectInput") { Pipewire.preferredDefaultAudioSource = n; return }
        const c = confirmer.createObject(provider, { request: request, of: n, node: n.id, muted: target.muted })
        const next = Object.assign({}, runs)
        next[request] = c
        runs = next
        c.writer.running = true
    }

    function settled(request: string): void {
        const c = runs[request]
        if (c) {
            c.live = false
            c.again.stop()
            if (c.writer.running) c.writer.running = false
            if (c.reader.running) c.reader.running = false
            const next = Object.assign({}, runs)
            delete next[request]
            runs = next
            Qt.callLater(() => c.destroy())
        }
        // settlement can run inside `readback`'s own evaluation: clear after it.
        Qt.callLater(() => provider.put(request, undefined))
    }
}
