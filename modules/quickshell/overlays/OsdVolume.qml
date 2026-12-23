// OsdVolume.qml
// the volume, at the volume buttons: only a slider. touched, it opens where it
// is into a panel with the speaker and the percentage; the slider is the same
// one in the same place, so a drag that opens it goes on. the geometry is
// ../primitives/osd.ts, the timer and the window OverlayHost.qml.
//
// the slider alone and any floating panel are clear glass; hanging from the
// bezel the panel is black there and clears inward (../docs/MATERIAL.md), and
// leaves back into it: black at an edge doesn't fade.
// muted: the track is empty and dim, the knob dim where the volume will be
// back. above 100%: the whole track is amber, and a brighter lap from its quiet
// end is how far above.
//
// @prop place - osd.ts OsdPlace, on a window that covers the output
// @prop backdrop - what the glass refracts (GlassBackdrop's texture), or null
// @prop progress - materialize, 0..1
// @prop closing - it is leaving and takes no more input
// @prop held - read-only: a finger is on it, or a pointer that moved there
// @prop hit - read-only: the item that takes input
// @prop reserved - read-only: the open panel's bounds with its shadow
// @fn letGo() - its place changed under a press: nothing is set

import Quickshell
import Quickshell.Services.Pipewire
import QtQuick

import "../design" as Design
import "../controls" as Controls
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Logic
import "../symbols" as Symbols

Item {
    id: root

    property var place: Logic.osdHome(out, 0, 0)
    property Item backdrop: null
    property real progress: 1
    property bool closing: false

    readonly property bool held: finger.active || slider.pressed || pointer.moved
    readonly property alias hit: hit
    readonly property real spill: Design.Theme.t.liquidGlass.spill
    readonly property var reserved: Logic.inflate(Logic.osdBounds(out, place), spill)

    readonly property var sink: Pipewire.defaultAudioSink
    readonly property real volume: sink?.audio?.volume ?? 0
    readonly property bool muted: sink?.audio?.muted ?? false
    readonly property real over: Math.max(0, volume - 1)

    readonly property var ink: Design.Theme.t.glassInk
    readonly property var out: ({ width: width, height: height })
    readonly property var outline: Logic.osdOutline(out, place, open.position)
    readonly property var middle: Logic.osdSlider(out, place)

    function letGo(): void { slider.cancelPress() }

    PwObjectTracker {
        objects: root.sink ? [root.sink] : []
    }

    // 0 the slider alone, 1 the panel. it stays open until it leaves.
    property bool opened: false
    onHeldChanged: if ((finger.active || slider.pressed) && !closing) opened = true
    onClosingChanged: {
        if (closing) leaving = true
        else opened = held
    }
    onOpenedChanged: open.to(opened ? 1 : 0)
    Primitives.Fluid {
        id: open
        tuning: Design.Theme.t.fluidRelease
    }

    // px a hanging panel has gone back into the bezel. a leave turned around
    // keeps on from where it is.
    property bool leaving: false
    onProgressChanged: if (progress >= 1 && !closing) leaving = false
    readonly property real away: leaving ? (1 - Math.min(Math.max(progress, 0), 1)) * outline.black * Logic.osdSize.open : 0

    Item {
        id: stage
        width: parent.width
        height: parent.height
        x: root.place.edge === "left" ? -root.away : root.place.edge === "right" ? root.away : 0
        y: root.place.edge === "top" ? -root.away : root.place.edge === "bottom" ? root.away : 0

        Primitives.LiquidGlass {
            readonly property var r: root.outline.rect
            x: r.x - root.spill
            y: r.y - root.spill
            width: r.width + root.spill * 2
            height: r.height + root.spill * 2
            spec: Design.Theme.t.liquidGlass
            backdrop: root.backdrop
            progress: root.progress
            metrics: Object.assign({ padding: 0, border: 0 }, root.outline.radii)
            tint: {
                const black = root.outline.black
                if (black <= 0) return "clear"
                const attached = {}
                attached[root.place.edge] = Logic.osdSize.open
                const clear = spec.clearVeil
                return { attached: attached, overscan: root.outline.over, startVeil: clear + (1 - clear) * black, endVeil: clear }
            }
        }

        // on the panel's far side from the edge: the speaker by the quiet end, the
        // percentage by the loud one.
        Item {
            id: words
            anchors.fill: parent
            visible: opacity > 0
            opacity: Math.max(0, open.progress * 2 - 1) * root.progress
            function spot(end: int): var {
                const along = root.place.along + end * root.place.louder * (Logic.osdSize.length / 2 - 16)
                const depth = root.place.inset + Logic.osdSize.open - 25
                return Logic.edgeRect(root.out, root.place.edge, along, along, depth, depth)
            }
            Symbols.Symbol {
                readonly property var at: words.spot(-1)
                width: Design.Theme.t.iconColumn
                height: width
                x: at.x - width / 2
                y: at.y - height / 2
                name: root.muted ? "speaker.slash.fill" : "speaker.wave.3.fill"
                value: Math.min(1, root.volume)
                pointSize: 13
                color: root.ink.fg
            }
            Primitives.T {
                readonly property var at: words.spot(1)
                x: at.x - width / 2
                y: at.y - height / 2
                // under a finger, what letting go would set.
                text: Math.round((slider.showingDragValue ? slider.visualValue : root.volume) * 100) + "%"
                numeric: true
                ink: root.ink
                tone: root.muted ? "muted" : "fg"
            }
        }

        Controls.Slider {
            id: slider
            width: Logic.osdSize.length
            height: implicitHeight
            x: root.middle.x - width / 2
            y: root.middle.y - height / 2
            rotation: root.middle.turn
            opacity: (enabled ? 1 : 0.5) * root.progress
            value: Math.min(1, root.volume)
            showTicks: root.opened
            ink: Object.assign({}, root.ink, { fill: root.over > 0 ? "#A8620A" : "#8E8E93", preview: root.over > 0 ? "#7A4708" : root.ink.preview, fillDisabled: "transparent" })
            // the output dragged for: one that connects mid-drag keeps its own volume.
            target: String(root.sink?.id ?? "")
            enabled: !!root.sink?.audio && !root.muted
            onChangeEnd: value => { if (root.sink?.audio) root.sink.audio.volume = value }

            // how far above 100%.
            Rectangle {
                visible: root.over > 0 && !root.muted && !slider.pressed
                x: 1
                anchors.verticalCenter: parent.verticalCenter
                width: Math.min(parent.width - 2 - slider.thumbSize, Math.max(height, root.over * parent.width))
                height: slider.trackHeight
                radius: height / 2
                color: "#FFB340"
            }
        }
    }

    // over the slider, so its own grab hides no finger from this.
    Item {
        id: hit
        readonly property var r: Logic.osdHit(root.out, root.place, root.opened)
        x: r.x
        y: r.y
        width: r.width
        height: r.height
        PointHandler { id: finger }
        // a pointer parked where it comes up isn't using it: only one that moves.
        HoverHandler {
            id: pointer
            property bool moved: false
            property var from: null
            onHoveredChanged: { moved = false; from = hovered ? point.scenePosition : null }
            onPointChanged: if (hovered && from !== null && (point.scenePosition.x !== from.x || point.scenePosition.y !== from.y)) moved = true
        }
    }
}
