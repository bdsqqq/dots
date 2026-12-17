pragma ComponentBehavior: Bound

import Quickshell.Io
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

Item {
    id: brightnessModule

    // the card's frame, for ControlCenter's merged glass: its geometry is this
    // item's, its metrics the card's resolved radii.
    property alias frame: card

    property real brightness: 0.5
    readonly property int minimumBrightnessPercent: 3

    implicitHeight: card.implicitHeight
    Layout.fillWidth: true

    Process {
        id: brightnessReader
        command: ["brightnessctl", "-m"]

        stdout: SplitParser {
            onRead: function (data) {
                let parts = data.trim().split(",");
                if (parts.length >= 4) {
                    let percent = parseInt(parts[3].replace("%", ""));
                    let clampedPercent = Math.max(brightnessModule.minimumBrightnessPercent, percent);
                    brightnessModule.brightness = clampedPercent / 100;
                    if (percent < brightnessModule.minimumBrightnessPercent) {
                        brightnessSetter.targetPercent = brightnessModule.minimumBrightnessPercent;
                        brightnessSetter.running = true;
                    }
                }
            }
        }
    }

    Process {
        id: brightnessSetter
        property int targetPercent: 50
        command: ["brightnessctl", "set", Math.max(brightnessModule.minimumBrightnessPercent, targetPercent) + "%"]
    }

    Timer {
        interval: 2000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: brightnessReader.running = true
    }

    Primitives.Frame {
        id: card
        anchors.fill: parent
        material: "glass"
        // ControlCenter paints the five cards as one merged body.
        grouped: true

        ColumnLayout {
            id: content
            anchors.fill: parent
            spacing: Design.Theme.t.space1

            Controls.CardHeader {
                ink: card.ink
                symbol: brightnessModule.brightness < 0.5 ? "sun.min.fill" : "sun.max.fill"
                title: "display"

                Primitives.T {
                    ink: card.ink
                    text: Math.round(brightnessModule.brightness * 100) + "%"
                    numeric: true
                    size: "footnote"
                    tone: "muted"
                }
            }

            Controls.Slider {
                id: slider
                ink: card.ink
                Layout.fillWidth: true
                minimumValue: brightnessModule.minimumBrightnessPercent / 100
                value: brightnessModule.brightness
                onChangeEnd: function (val) {
                    let clampedValue = Math.max(brightnessModule.minimumBrightnessPercent / 100, val);
                    brightnessModule.brightness = clampedValue;
                    brightnessSetter.targetPercent = Math.max(brightnessModule.minimumBrightnessPercent, Math.round(clampedValue * 100));
                    brightnessSetter.running = true;
                }
            }
        }
    }
}
