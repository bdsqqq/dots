// OsdVolume.qml
// Volume overlay displaying sink status with slider.
// Why: same Slider control as ControlCenter ensures visual consistency.
//      Minimal layout optimized for quick glance during key presses.

import Quickshell
import Quickshell.Services.Pipewire
import QtQuick
import QtQuick.Layouts

import "../design" as Design
import "../controls" as Controls
import "../primitives" as Primitives
import "../symbols" as Symbols

Primitives.Surface {
    id: root

    readonly property int panelPadding: Design.Theme.t.space4
    readonly property real desiredWidth: layout.implicitWidth + panelPadding * 2
    readonly property real sinkVolume: Pipewire.defaultAudioSink?.audio.volume ?? 0
    readonly property real visualVolume: Math.max(0, Math.min(1, sinkVolume))
    property real availableWidth: 0

    implicitWidth: availableWidth > 0 ? Math.min(availableWidth * 0.36, Math.max(availableWidth * 0.18, desiredWidth)) : desiredWidth
    implicitHeight: layout.implicitHeight + panelPadding * 2
    width: implicitWidth
    height: implicitHeight

    showBorder: true

    // track sink for volume/muted updates
    PwObjectTracker {
        objects: [Pipewire.defaultAudioSink]
    }

    ColumnLayout {
        id: layout
        anchors.fill: parent
        anchors.margins: root.panelPadding
        spacing: Design.Theme.t.space2

        // header: icon + label + percentage
        RowLayout {
            Layout.fillWidth: true
            spacing: Design.Theme.t.space3

            // the waves light up with the volume; muting slides the speaker
            // over and draws the slash, like SF Symbols on macOS.
            Symbols.Symbol {
                Layout.preferredWidth: 22
                Layout.preferredHeight: 18
                name: Pipewire.defaultAudioSink?.audio.muted ? "speaker.slash.fill" : "speaker.wave.3.fill"
                value: root.visualVolume
                pointSize: 13
                color: Design.Theme.t.fg
            }

            Item { Layout.fillWidth: true }

            Text {
                text: Math.round(root.visualVolume * 100) + "%"
                color: Pipewire.defaultAudioSink?.audio.muted ? Design.Theme.t.muted : Design.Theme.t.fg
                font.family: Design.Theme.t.fontNumeric
                renderType: Text.NativeRendering
                font.pixelSize: Design.Theme.t.bodyMd

                Behavior on color {
                    ColorAnimation { duration: Design.Theme.t.durationMed; easing.type: Easing.OutQuint }
                }
            }
        }

        // slider: same control as ControlCenter
        Controls.Slider {
            Layout.fillWidth: true
            value: root.visualVolume
            enabled: Pipewire.defaultAudioSink?.audio !== null && !Pipewire.defaultAudioSink?.audio.muted
            onChangeEnd: function(val) {
                if (Pipewire.defaultAudioSink?.audio) {
                    Pipewire.defaultAudioSink.audio.volume = val
                }
            }
        }
    }
}
