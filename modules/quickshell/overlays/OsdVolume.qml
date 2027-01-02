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
// end is how far above. no sink, or one pipewire hasn't told of yet: an empty
// track, no number, and it takes nothing.
//
// @prop registry - the shell's verticals (../verticals/Registry.qml)
// @prop place - osd.ts OsdPlace, on a window that covers the output
// @prop backdrop - what the glass refracts (GlassBackdrop's texture), or null.
//   not read where niri draws the glass (../primitives/NiriGlass.qml)
// @prop progress - materialize, 0..1
// @prop closing - it is leaving and takes no more input
// @prop held - read-only: a finger or a button is on it, or a pointer that moved there
// @prop hit - read-only: the item that takes input
// @prop reserved - read-only: the open panel's bounds with its shadow
// @fn letGo() - its place changed under a press: nothing is set

import Quickshell
import Quickshell.Services.Pipewire
import QtQml
import QtQuick

import "../design" as Design
import "../controls" as Controls
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Logic
import "../symbols" as Symbols

Item {
    id: root

    property var registry: null
    property var place: Logic.osdHome(out, 0, 0)
    property Item backdrop: null
    property real progress: 1
    property bool closing: false

    // pressed, by any finger until the last one lifts.
    readonly property bool down: presses.fingers.length > 0 || presses.button || slider.pressed
    readonly property bool held: down || pointer.moved
    readonly property alias hit: hit
    readonly property real spill: Design.Theme.t.liquidGlass.spill
    readonly property var reserved: Logic.inflate(Logic.osdBounds(out, place), spill)

    // what wpctl read (../verticals/sound.ts): quickshell's node says what was
    // last written to it, whether or not it took.
    readonly property var sound: registry?.stateOf("sound") ?? null
    readonly property bool known: sound !== null && sound.bound
    readonly property real volume: known ? sound.volume / 100 : 0
    readonly property bool muted: known && sound.muted
    // the node tells of a mute a reading sooner: it may end a press, no more.
    readonly property var node: Pipewire.defaultAudioSink
    readonly property var pending: registry?.pendingFor("sound") ?? null
    readonly property bool settable: known && !muted && !!node?.audio && node.ready && !node.audio.muted && (!pending || pending.op === "setVolume")
    readonly property real over: Math.max(0, volume - 1)

    readonly property var ink: Design.Theme.t.glassInk
    readonly property var out: ({ width: width, height: height })
    readonly property var outline: Logic.osdOutline(out, place, open.position)
    readonly property var middle: Logic.osdSlider(out, place)
    readonly property var samples: Logic.osdSamples(out, place, open.position)

    function letGo(): void { slider.cancelPress() }
    // a press is for the sink it began on (the slider's `target`, a handle no
    // other sink gets), as long as that can be set.
    onSettableChanged: if (!settable) letGo()
    onNodeChanged: letGo()
    function commit(value: real): void {
        if (settable) registry.invoke("sound", "setVolume", { id: sound.current, percent: Math.round(value * 100) })
    }

    // 0 the slider alone, 1 the panel. it stays open until it leaves.
    property bool opened: false
    onDownChanged: if (down && !closing) opened = true
    onClosingChanged: {
        leaving = closing
        if (!closing) opened = down
    }
    onOpenedChanged: open.to(opened ? 1 : 0)
    Primitives.Fluid {
        id: open
        tuning: Design.Theme.t.fluidRelease
    }

    // px a hanging panel has gone back into the bezel. a leave turned around is
    // back at once: it takes fingers again, where it is.
    property bool leaving: false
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
            byNiri: true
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
                visible: root.known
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
                text: root.known ? Math.round((slider.showingDragValue && slider.axis !== "y" ? slider.releaseValue : root.volume) * 100) + "%" : "–"
                numeric: true
                ink: root.ink
                tone: root.muted ? "muted" : "fg"
            }
        }

        Rectangle {
            visible: !root.known
            anchors.centerIn: slider
            width: slider.width - slider.trackInset * 2
            height: slider.trackHeight
            rotation: slider.rotation
            radius: height / 2
            color: "transparent"
            border.width: 1
            border.color: root.ink.line
            opacity: 0.5 * root.progress
        }

        Controls.Slider {
            id: slider
            visible: root.known
            width: Logic.osdSize.length
            height: implicitHeight
            x: root.middle.x - width / 2
            y: root.middle.y - height / 2
            rotation: root.middle.turn
            opacity: (enabled ? 1 : 0.5) * root.progress
            value: Math.min(1, root.volume)
            showTicks: root.opened
            ink: Object.assign({}, root.ink, { fill: root.over > 0 ? "#A8620A" : "#8E8E93", preview: root.over > 0 ? "#7A4708" : root.ink.preview, fillDisabled: "transparent" })
            target: root.sound?.current ?? ""
            enabled: root.settable
            // as deep as `hit`: what opens it also sets it.
            minHitHeight: Logic.osdSize.rest + (44 - Logic.osdSize.rest) * 2 + 2
            onChangeEnd: value => root.commit(value)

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
        Window.onWindowChanged: presses.none()
        // what is down on it, by its grabs: they begin and end once per point,
        // a cancel too. `active` won't do: any event without its point, a mouse
        // beside a still finger, drops it. a handler follows one finger, and
        // siblings of one type take one each: as many as the panel reports.
        QtObject {
            id: presses
            property var fingers: []
            property bool button: false
            function begins(change: int): bool { return change === PointerDevice.GrabPassive }
            function finger(change: int, id: int): void {
                const rest = fingers.filter(f => f !== id)
                fingers = begins(change) ? rest.concat([id]) : rest
            }
            // out of its window no grab is told of any more.
            function none(): void {
                root.letGo()
                fingers = []
                button = false
                pointer.moved = false
            }
        }
        Instantiator {
            model: 10
            PointHandler {
                parent: hit
                acceptedDevices: PointerDevice.TouchScreen
                // or the mouse press qt makes of a touch nobody took ends it.
                acceptedButtons: Qt.NoButton
                onGrabChanged: (change, point) => presses.finger(change, point.id)
            }
        }
        PointHandler {
            acceptedDevices: PointerDevice.AllDevices & ~PointerDevice.TouchScreen
            onGrabChanged: change => presses.button = presses.begins(change)
        }
        // a pointer parked where it comes up isn't using it: only one that moves.
        // qt moves a pointer along with a finger and leaves it there, also when
        // the compositor cancels the touch: that one never counts.
        HoverHandler {
            id: pointer
            property bool moved: false
            property var from: null
            readonly property bool finger: presses.fingers.length > 0
            onFingerChanged: { moved = false; from = null }
            onHoveredChanged: { moved = false; from = hovered ? point.scenePosition : null }
            onPointChanged: {
                if (!hovered || finger) return
                const at = point.scenePosition
                if (from === null) from = at
                else if (at.x !== from.x || at.y !== from.y) moved = true
            }
        }
    }
}
