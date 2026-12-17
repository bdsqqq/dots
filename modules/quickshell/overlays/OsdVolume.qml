// OsdVolume.qml
// Volume overlay displaying sink status with slider.
// Why: same Slider control as ControlCenter ensures visual consistency.
//      Minimal layout optimized for quick glance during key presses.
// a clear glass root frame: OverlayHost hands it a snapshot of the screen as
// `backdrop` to refract, and its content draws with the frame's glass ink in
// both modes.

import Quickshell
import Quickshell.Services.Pipewire
import QtQuick
import QtQuick.Layouts

import "../design" as Design
import "../controls" as Controls
import "../primitives" as Primitives
import "../symbols" as Symbols

Primitives.Frame {
    id: root

    readonly property real sinkVolume: Pipewire.defaultAudioSink?.audio.volume ?? 0
    readonly property real visualVolume: Math.max(0, Math.min(1, sinkVolume))
    property real availableWidth: 0
    // clear glass: glass ink plus a dark keyline, so the light icon, label
    // and slider stay readable when the backdrop is white (MATERIAL.md).
    readonly property var glyphInk: Design.Theme.t.clearGlassInk

    material: "glass"
    tint: "clear"
    width: availableWidth > 0 ? Math.min(availableWidth * 0.36, Math.max(availableWidth * 0.18, implicitWidth)) : implicitWidth
    height: implicitHeight

    // track sink for volume/muted updates
    PwObjectTracker {
        objects: [Pipewire.defaultAudioSink]
    }

    ColumnLayout {
        id: layout
        anchors.fill: parent
        spacing: Design.Theme.t.space2

        // header: icon + label + percentage
        RowLayout {
            Layout.fillWidth: true
            spacing: Design.Theme.t.space2

            // the waves light up with the volume; muting slides the speaker
            // over and draws the slash, like SF Symbols on macOS.
            Symbols.Symbol {
                Layout.preferredWidth: Design.Theme.t.iconColumn
                Layout.preferredHeight: Design.Theme.t.iconColumn
                name: Pipewire.defaultAudioSink?.audio.muted ? "speaker.slash.fill" : "speaker.wave.3.fill"
                value: root.visualVolume
                pointSize: 13
                color: root.glyphInk.fg
                keyline: root.glyphInk.keyline
            }

            Item { Layout.fillWidth: true }

            Primitives.T {
                text: Math.round(root.visualVolume * 100) + "%"
                numeric: true
                ink: root.glyphInk
                tone: Pipewire.defaultAudioSink?.audio.muted ? "muted" : "fg"
            }
        }

        // slider: same control as ControlCenter
        Controls.Slider {
            Layout.fillWidth: true
            value: root.visualVolume
            ink: root.glyphInk
            enabled: Pipewire.defaultAudioSink?.audio !== null && !Pipewire.defaultAudioSink?.audio.muted
            onChangeEnd: function(val) {
                if (Pipewire.defaultAudioSink?.audio) {
                    Pipewire.defaultAudioSink.audio.volume = val
                }
            }
        }
    }
}
