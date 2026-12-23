// MicProvider.qml
// the mic vertical's provider: the inputs and the default one from
// Quickshell.Services.Pipewire, its mute from wpctl. what a reading, a change
// or a request means is mic.ts's (`Ear`, micStep); this keeps the ear, tells
// it what happened and does what it answers.
//
// a mute is written through quickshell's own handle on the node
// (`audio.muted`), not `wpctl set-mute <id>`: ids are reused, and by the time
// wpctl looks one up it may be another microphone. pipewire refuses to bind a
// reused id (context.c global_is_stale), and a handle whose node is gone
// reaches nothing. that property also reads as done before pipewire has the
// write, so what shows, and what confirms a request, is wpctl's reading.
// and it drops a write of what it holds already, right or wrong. it's never
// talked round by writing the opposite: that would open a muted microphone.
// the node is let go and taken again (`held`), which reads its mute anew.
// that needs every other PwObjectTracker to leave inputs alone.
//
// nothing runs at rest: wpctl starts when the default input or its mute
// changes, or for a request. the input's volume is no cue: apps adjust it all
// the time (automatic gain).
//
// @prop registry - Registry.qml: other verticals' state and `invoke`
//
//   dispatch(request, op, target)
//     setMuted    { id, gen, muted }    → write, then read until it agrees
//     selectInput { id, gen }           → becomes the default source
//   settled(request)                    forget that request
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
    property bool held: true
    PwObjectTracker { objects: provider.held && provider.source ? [provider.source] : [] }

    // node object → gen, as in SoundProvider.qml: mutated without notifying.
    property var gens: ({ seen: [], next: 0 })
    function genOf(n: var): int {
        let e = gens.seen.find(x => x.o === n)
        if (!e) {
            e = { o: n, g: ++gens.next }
            gens.seen.push(e)
        }
        return e.g
    }
    // as text, which notifies only when it differs: any stream that comes or
    // goes changes `Pipewire.nodes`, and rarely anything here.
    readonly property var readback: JSON.parse(snapshot)
    readonly property string snapshot: {
        const sources = []
        const live = []
        const nodes = Pipewire.nodes.values
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i]
            if (!isInput(n)) continue
            const g = genOf(n)
            live.push(n)
            sources.push({ node: n.id, name: n.name || "", gen: g, label: n.nickname || n.description || n.name || "" })
        }
        const current = source ? genOf(source) : 0
        gens.seen = gens.seen.filter(x => live.indexOf(x.o) >= 0 || x.o === source)
        return JSON.stringify({ backend: Pipewire.ready, sources: sources, current: current, known: Logic.micKnown(ear, cue) })
    }

    readonly property var cue: source ? { key: genOf(source), ready: source.ready, muted: source.audio.muted } : null
    // at once, so that a default that left and came back is seen to have left.
    // not while this is being made: `readback` is what first reads `cue` then.
    property bool made: false
    onCueChanged: if (made) step({ type: "cue", cue: cue })
    Component.onCompleted: { made = true; step({ type: "cue", cue: cue }) }

    property var ear: Logic.micEar
    function step(event: var): void {
        const r = Logic.micStep(ear, event)
        if (r.ear !== ear) ear = r.ear
        for (const e of r.effects) {
            switch (e.do) {
            case "write":
                source.audio.muted = e.muted
                // one quickshell refused (it logs why) left its mute as it was.
                step({ type: "cue", cue: cue })
                break
            case "rebind":
                held = false
                held = true
                break
            case "read":
                reader.command = ["wpctl", "get-volume", String(source.id)]
                reader.got = ""
                reader.late = false
                reader.ok = false
                deadline.restart()
                reader.running = true
                break
            case "resume":
                Qt.callLater(() => provider.step({ type: "fresh" }))
                break
            case "kill":
                stopReading()
                break
            case "retry":
                again.interval = e.ms
                again.restart()
                break
            case "fail":
                failed(e.request, e.reason)
                break
            }
        }
    }
    // not terminate: a wpctl that hangs may not heed it. a pid of 0 would be us.
    function stopReading(): void {
        if (reader.processId > 0) reader.signal(9)
    }
    Process {
        id: reader
        property string got: ""
        property bool late: false
        property bool ok: false
        stdout: StdioCollector { onStreamFinished: reader.got = text }
        // comes before `running` changes. status 0: not by a signal.
        onExited: (code, status) => { ok = code === 0 && status === 0 }
        // a wpctl that can't start only says this.
        onRunningChanged: {
            if (running) return
            deadline.stop()
            provider.step({ type: "read", text: got, ok: ok, late: late })
        }
    }
    Timer {
        id: deadline
        interval: Logic.micReadMs
        onTriggered: { reader.late = true; provider.stopReading() }
    }
    Timer {
        id: again
        onTriggered: provider.step({ type: "retry" })
    }

    function dispatch(request: string, op: string, target: var): void {
        const e = target ? gens.seen.find(x => x.o && x.g === target.gen) : null
        const n = e ? e.o : null
        if (!isInput(n)) { failed(request, "disappeared"); return }
        if (op === "selectInput") { Pipewire.preferredDefaultAudioSource = n; return }
        step({ type: "cue", cue: cue })
        step({ type: "write", request: request, key: target.gen, muted: target.muted })
    }

    // settlement can run inside `readback`'s own evaluation: forget after it.
    function settled(request: string): void {
        Qt.callLater(() => provider.step({ type: "drop", request: request }))
    }
}
