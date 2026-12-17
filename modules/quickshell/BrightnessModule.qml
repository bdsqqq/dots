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

    // one brightnessctl at startup names the device and its maximum; after
    // that the sysfs file is watched (inotify), so nothing runs while the
    // level holds. brightnessctl and logind both write that file.
    property string device: ""
    property int maxBrightness: 0

    Process {
        id: deviceProbe
        running: true
        command: ["brightnessctl", "-m"]
        stdout: StdioCollector {
            onStreamFinished: {
                const parts = text.trim().split("\n")[0].split(",");
                if (parts.length >= 5) {
                    brightnessModule.maxBrightness = parseInt(parts[4]) || 0;
                    brightnessModule.device = parts[0];
                }
            }
        }
    }

    FileView {
        id: levelFile
        path: brightnessModule.device.length > 0 ? "/sys/class/backlight/" + brightnessModule.device + "/brightness" : ""
        watchChanges: true
        printErrors: false
        onFileChanged: reload()
        onLoaded: brightnessModule.adopt(parseInt(text()))
    }

    function adopt(raw) {
        if (!(maxBrightness > 0) || isNaN(raw)) return;
        const percent = Math.round(raw * 100 / maxBrightness);
        const next = Math.max(minimumBrightnessPercent, percent) / 100;
        if (next !== brightness) brightness = next;
        if (percent < minimumBrightnessPercent) {
            brightnessSetter.targetPercent = minimumBrightnessPercent;
            brightnessSetter.running = true;
        }
    }

    Process {
        id: brightnessSetter
        property int targetPercent: 50
        command: ["brightnessctl", "set", Math.max(brightnessModule.minimumBrightnessPercent, targetPercent) + "%"]
    }

    // a 4×1 slider card (docs/refs/12): a 44px header with the percentage,
    // then a 44px track target, side insets only.
    Primitives.Frame {
        id: card
        anchors.fill: parent
        material: "glass"
        // ControlCenter paints the five cards as one merged body.
        grouped: true
        padding: 0
        // a rounded card, not a pill: the Mac's slider cards (refs/12).
        radius: 28

        ColumnLayout {
            id: content
            anchors.fill: parent
            anchors.leftMargin: Design.Theme.t.cardPadding
            anchors.rightMargin: Design.Theme.t.cardPadding
            spacing: 0

            Controls.CardHeader {
                ink: card.ink
                rowHeight: 44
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
                Layout.preferredHeight: 44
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
