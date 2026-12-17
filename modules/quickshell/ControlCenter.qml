// ControlCenter.qml
// the control center: five cards down the right edge, drawn as one liquid
// glass body over a snapshot of the output taken as the window maps
// (primitives/GlassBackdrop.qml). the cards stay separate, clear lenses: merge
// 0 is a plain minimum, so each 8px gap stays open (shadow, no face or rim;
// primitives/glass.ts). expanding an accordion or scrolling moves the glass,
// never the captured pixels. see docs/MATERIAL.md, "proposed assignments".
//
// each module owns its card (`frame`, a grouped glass Frame) and draws its
// content in the card's ink; this window paints all five outlines once,
// behind the scrolling column, and takes taps only over the cards.
//
// @prop isOpen - controlled by the shell

import Quickshell
import Quickshell.Wayland
import Quickshell.Services.Pipewire
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "design" as Design
import "primitives" as Primitives

PanelWindow {
    id: controlCenter

    // PanelWindow already has `screen`; redeclaring it as a var shadowed the
    // window's own, so the snapshot could sample another output.
    required screen
    property bool isOpen: false
    property bool soundOutputExpanded: false

    readonly property int panelPadding: Design.Theme.t.space4
    readonly property int panelTopGap: Design.Theme.t.space2
    readonly property int oneColumnMinWidth: 320
    readonly property int twoColumnMinWidth: 560
    readonly property bool canUseTwoColumns: screen.width >= twoColumnMinWidth + panelPadding * 2

    anchors {
        top: true
        bottom: true
        right: true
    }

    implicitWidth: Math.min(
        screen.width,
        Math.max(
            contentColumn.implicitWidth + panelPadding * 2,
            (canUseTwoColumns ? twoColumnMinWidth : oneColumnMinWidth) + panelPadding * 2
        )
    )

    visible: isOpen
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-control-center"

    exclusiveZone: 0

    // taps land only on the cards, and not at all until the glass shows;
    // everything else on the strip falls through to the windows below.
    mask: Region {
        item: controlCenter.revealed ? cardsHit : nothing
    }

    Item {
        id: nothing
        width: 0
        height: 0
    }

    PwObjectTracker {
        objects: [ Pipewire.defaultAudioSink ]
    }

    // anchored right, below any reserved strip at the top: its origin on the
    // output is what it lost on each side.
    Primitives.GlassBackdrop {
        id: snapshot
        screen: controlCenter.screen
        mapped: controlCenter.visible
        outputOrigin: Qt.point(controlCenter.screen.width - controlCenter.width, controlCenter.screen.height - controlCenter.height)
    }

    // the five cards top to bottom: each one's box in the column and the frame
    // whose resolved radii it wears (a module's card fills the module).
    readonly property var cards: [
        { box: network, frame: network.frame },
        { box: bluetooth, frame: bluetooth.frame },
        { box: volumeCard, frame: volumeCard },
        { box: brightness, frame: brightness.frame },
        { box: battery, frame: battery.frame }
    ]
    // every card is a clear frame over the snapshot, so each picks its own
    // vibrant ink (Frame.ink, primitives/VibrantInk.qml); show the glass once
    // all five have, so no label fades through the wrong tone.
    readonly property bool revealed: snapshot.revealed && cards.every(card => card.frame.inkReady)
    // the cards' span in the viewport: scrolling and expansion move it (and
    // the glass with it) over the frozen snapshot; the pixels stay put.
    readonly property real glassTop: contentColumn.y - flickable.contentY
    readonly property real glassBottom: glassTop + contentColumn.height
    // relative to glassTop, the glass item's own origin minus spill.
    readonly property var glassShapes: cards.map(card => ({
        x: card.box.x,
        y: card.box.y,
        width: card.box.width,
        height: card.box.height,
        metrics: card.frame.metrics
    }))

    Item {
        id: stack
        anchors.fill: parent
        anchors.leftMargin: controlCenter.panelPadding
        anchors.rightMargin: controlCenter.panelPadding
        // hidden, not invisible, while the snapshot is taken and the cards
        // pick their ink.
        opacity: controlCenter.revealed ? 1 : 0

        // one painter for the five outlines, sized to their union plus spill;
        // the window's edge clips whatever has scrolled past it.
        Primitives.LiquidGlass {
            x: -spec.spill
            y: controlCenter.glassTop - spec.spill
            width: parent.width + spec.spill * 2
            height: controlCenter.glassBottom - controlCenter.glassTop + spec.spill * 2
            spec: Design.Theme.t.liquidGlass
            // five separate clear cards: never join parallel card edges
            // (docs/MATERIAL.md). merge stays at its default, 0.
            tint: "clear"
            backdrop: snapshot.texture
            shapes: controlCenter.glassShapes
        }

        // the cards' extent within the viewport: the input region.
        Item {
            id: cardsHit
            y: Math.max(0, controlCenter.glassTop)
            width: parent.width
            height: Math.max(0, Math.min(parent.height, controlCenter.glassBottom) - y)
        }

        Flickable {
            id: flickable
            anchors.fill: parent
            contentWidth: width
            contentHeight: contentColumn.implicitHeight + controlCenter.panelTopGap + Design.Theme.t.space4
            clip: true
            boundsBehavior: Flickable.StopAtBounds

            // ia pass (macos-inspired, not visual mimic):
            // - connectivity cards: wifi + bluetooth
            // - media/display cards: sound + brightness
            // - status/performance card: battery + tdp/gpu detail
            ColumnLayout {
                id: contentColumn
                y: controlCenter.panelTopGap
                width: flickable.width
                spacing: Design.Theme.t.space2

                NetworkModule {
                    id: network
                    frame.tint: "clear"
                    frame.backdrop: snapshot.texture
                    Layout.fillWidth: true
                }

                BluetoothModule {
                    id: bluetooth
                    frame.tint: "clear"
                    frame.backdrop: snapshot.texture
                    Layout.fillWidth: true
                }

                Primitives.Frame {
                    id: volumeCard
                    Layout.fillWidth: true
                    material: "glass"
                    grouped: true
                    tint: "clear"
                    backdrop: snapshot.texture

                    ColumnLayout {
                        id: volumeContent
                        anchors.fill: parent
                        spacing: Design.Theme.t.space1

                        Controls.CardHeader {
                            id: soundHeader
                            ink: volumeCard.ink
                            readonly property real level: Math.max(0, Math.min(1, Pipewire.defaultAudioSink?.audio.volume ?? 0))
                            symbol: Pipewire.defaultAudioSink?.audio.muted ? "speaker.slash.fill" : "speaker.wave.3.fill"
                            symbolValue: level
                            title: "sound"
                            detail: Pipewire.defaultAudioSink?.audio.muted ? "muted" : ""

                            Primitives.T {
                                ink: volumeCard.ink
                                text: Math.round(soundHeader.level * 100) + "%"
                                numeric: true
                                size: "footnote"
                                tone: "muted"
                            }

                            Controls.Switch {
                                ink: volumeCard.ink
                                checked: !(Pipewire.defaultAudioSink?.audio.muted ?? true)
                                disabled: Pipewire.defaultAudioSink?.audio === null
                                onToggled: function(next) {
                                    if (Pipewire.defaultAudioSink?.audio) {
                                        Pipewire.defaultAudioSink.audio.muted = !next;
                                    }
                                }
                            }
                        }

                        Controls.Slider {
                            ink: volumeCard.ink
                            Layout.fillWidth: true
                            value: Math.max(0, Math.min(1, Pipewire.defaultAudioSink?.audio.volume ?? 0))
                            enabled: Pipewire.defaultAudioSink?.audio !== null
                            onChangeEnd: function(val) {
                                if (Pipewire.defaultAudioSink?.audio) {
                                    Pipewire.defaultAudioSink.audio.volume = val;
                                }
                            }
                        }

                        Controls.Accordion {
                            ink: volumeCard.ink
                            outer: volumeCard.metrics
                            Layout.fillWidth: true
                            title: "output"
                            detail: Pipewire.defaultAudioSink?.nickname || Pipewire.defaultAudioSink?.description || Pipewire.defaultAudioSink?.name || "unknown"
                            expanded: controlCenter.soundOutputExpanded
                            onToggled: function(next) { controlCenter.soundOutputExpanded = next }

                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 0

                                Repeater {
                                    model: Pipewire.nodes

                                    Controls.MenuItem {
                                        id: sinkItem
                                        ink: volumeCard.ink
                                        outer: volumeCard.metrics
                                        required property PwNode modelData
                                        visible: modelData.isSink && modelData.audio && !modelData.isStream
                                        Layout.fillWidth: true
                                        implicitHeight: visible ? Design.Theme.t.rowHeight : 0
                                        label: modelData.nickname || modelData.description || modelData.name || "unknown"
                                        checked: modelData === Pipewire.defaultAudioSink

                                        onSelected: {
                                            Pipewire.preferredDefaultAudioSink = modelData;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                BrightnessModule {
                    id: brightness
                    frame.tint: "clear"
                    frame.backdrop: snapshot.texture
                    Layout.fillWidth: true
                }

                BatteryModule {
                    id: battery
                    frame.tint: "clear"
                    frame.backdrop: snapshot.texture
                    Layout.fillWidth: true
                }
            }
        }
    }
}
