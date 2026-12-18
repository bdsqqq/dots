pragma ComponentBehavior: Bound

import Quickshell.Io
import QtQuick
import QtQuick.Layouts
import QtQuick.Window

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

    // `brightness` is the requested level, what the slider shows. the kernel
    // notifies `actual_brightness` (not `brightness`) on hardware/hotkey
    // changes, so that file is watched too, as a trigger to reread the
    // requested level. both are reread whenever the panel opens.
    readonly property string sysfsDir: device.length > 0 ? "/sys/class/backlight/" + device + "/" : ""
    FileView {
        id: levelFile
        path: brightnessModule.sysfsDir.length > 0 ? brightnessModule.sysfsDir + "brightness" : ""
        watchChanges: true
        printErrors: false
        onFileChanged: reload()
        onLoaded: brightnessModule.adopt(parseInt(text()))
    }
    FileView {
        id: actualFile
        path: brightnessModule.sysfsDir.length > 0 ? brightnessModule.sysfsDir + "actual_brightness" : ""
        watchChanges: true
        preload: false
        printErrors: false
        onFileChanged: levelFile.reload()
    }
    readonly property bool shown: Window.window !== null && Window.window.visible
    onShownChanged: if (shown && levelFile.path.length > 0) levelFile.reload()

    // the floor in the device's own steps: 3% of a coarse range isn't a whole
    // step, and a percent rounded back from raw can sit under 3% at a level
    // that already is the floor (max 48: raw 1 reads 2%). so the floor is
    // raw ceil(max * 3%), compared and set in raw steps; a level at or above
    // it is never re-set.
    readonly property int minimumRaw: Math.ceil(maxBrightness * minimumBrightnessPercent / 100)
    function adopt(raw) {
        if (!(maxBrightness > 0) || isNaN(raw)) return;
        const percent = Math.round(raw * 100 / maxBrightness);
        const next = Math.max(minimumBrightnessPercent, percent) / 100;
        if (next !== brightness) brightness = next;
        if (raw < minimumRaw && !brightnessSetter.running) {
            brightnessSetter.target = String(minimumRaw);
            brightnessSetter.running = true;
        }
    }

    Process {
        id: brightnessSetter
        // a raw step ("2") or a percent ("40%").
        property string target: "50%"
        command: ["brightnessctl", "set", target]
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
                    brightnessSetter.target = Math.max(brightnessModule.minimumBrightnessPercent, Math.round(clampedValue * 100)) + "%";
                    brightnessSetter.running = true;
                }
            }
        }
    }
}
