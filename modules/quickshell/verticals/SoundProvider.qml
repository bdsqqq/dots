// SoundProvider.qml
// the sound vertical's provider (verticals/sound.ts), straight from
// Quickshell.Services.Pipewire: the sinks, the default one and its audio.
// writes go to the node the vertical resolved at submission, by id.

import QtQuick
import Quickshell
import Quickshell.Services.Pipewire

Scope {
    id: provider

    signal failed(string request, string reason)

    PwObjectTracker {
        objects: [ Pipewire.defaultAudioSink ]
    }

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
            volume: bound ? d.audio.volume : null
        }
    }

    function nodeOf(id: int): var {
        const nodes = Pipewire.nodes.values
        for (let i = 0; i < nodes.length; i++) if (nodes[i] && nodes[i].id === id) return nodes[i]
        return null
    }

    function dispatch(request: string, op: string, target: var): void {
        const n = target ? nodeOf(target.node) : null
        if (!n) { failed(request, "disappeared"); return }
        if (op === "selectOutput") Pipewire.preferredDefaultAudioSink = n
        else if (op === "setMuted") { if (n.audio) n.audio.muted = target.muted; else failed(request, "disappeared") }
        else if (op === "setVolume") { if (n.audio) n.audio.volume = target.percent / 100; else failed(request, "disappeared") }
    }
}
