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
    // the header row: the expansion's catcher maps this disclosure.
    property alias header: header

    property real brightness: 0.5
    readonly property int minimumBrightnessPercent: 3
    // driver: false (a control center with supplied providers) runs no
    // brightnessctl and reads no sysfs. registry: when set, the card shows
    // the display vertical's readback and writes through `invoke`, so the
    // registry's provider is the only writer and a preview never reads back.
    property bool driver: true
    property var registry: null
    readonly property var vertical: registry ? registry.stateOf("display") : null
    // a hold on the track (Slider.holdEnabled) or the header, and a tap on it:
    // ControlCenter opens the display detail for both.
    signal held()
    signal disclosed()
    property bool holdEnabled: false
    // the tile shows the PRIMARY display (verticals/displays.ts tileOf): the
    // built-in's backlight, or an external primary's DDC/CI level. with two
    // or more displays its title says how many.
    readonly property var tile: registry ? (registry.displaysTileInfo ?? null) : null
    readonly property bool external: tile !== null && !tile.builtin
    readonly property bool externalLevel: external && tile.brightness === "ddc" && tile.percent >= 0
    readonly property real shownLevel: external ? (externalLevel ? tile.percent / 100 : 0)
        : registry ? (vertical ? vertical.percent / 100 : 0) : brightness

    readonly property bool levelKnown: external ? externalLevel : registry === null || vertical !== null

    implicitHeight: card.implicitHeight

    property string note: ""
    // the request this card sent last: its later failure shows in the
    // header like a refusal (registry.ts gridText), until the next or close.
    property string mine: ""
    property bool open: true
    onOpenChanged: if (!open) { mine = ""; note = "" }
    readonly property string headerText: registry ? registry.gridText("display", mine, note) : note
    Timer {
        id: noteClear
        interval: 4000
        onTriggered: brightnessModule.note = ""
    }

    // one brightnessctl at startup names the device and its maximum; after
    // that the sysfs file is watched (inotify), so nothing runs while the
    // level holds. brightnessctl and logind both write that file.
    property string device: ""
    property int maxBrightness: 0
    // for verticals/DisplayProvider.qml: `brightness` above is what the
    // slider shows (set before the write lands). these are only the device:
    // probed once brightnessctl -m finished; readPercent is the last level
    // read from sysfs (-1 until the first read).
    property bool probed: false
    readonly property bool hasBacklight: probed && device.length > 0 && maxBrightness > 0
    property int readPercent: -1

    Process {
        id: deviceProbe
        running: brightnessModule.driver
        command: ["brightnessctl", "-m"]
        stdout: StdioCollector {
            onStreamFinished: {
                const parts = text.trim().split("\n")[0].split(",");
                if (parts.length >= 5) {
                    brightnessModule.maxBrightness = parseInt(parts[4]) || 0;
                    brightnessModule.device = parts[0];
                }
                brightnessModule.probed = true;
            }
        }
        onExited: brightnessModule.probed = true
    }

    // `brightness` is the requested level, what the slider shows. the kernel
    // notifies `actual_brightness` (not `brightness`) on hardware/hotkey
    // changes, so that file is watched too, as a trigger to reread the
    // requested level. both are reread whenever the panel opens.
    readonly property string sysfsDir: driver && device.length > 0 ? "/sys/class/backlight/" + device + "/" : ""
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
        readPercent = percent;
        const next = Math.max(minimumBrightnessPercent, percent) / 100;
        if (next !== brightness) brightness = next;
        if (driver && raw < minimumRaw && !brightnessSetter.running) {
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
                id: header
                ink: card.ink
                rowHeight: 44
                known: brightnessModule.levelKnown
                symbol: brightnessModule.shownLevel < 0.5 ? "sun.min.fill" : "sun.max.fill"
                title: brightnessModule.tile && brightnessModule.tile.count >= 2 ? "display · " + brightnessModule.tile.count + " displays" : "display"
                // a refused write says so here for a few seconds.
                // auto-brightness (the built-in's) says so; its switch is in the card this opens.
                detail: brightnessModule.headerText !== "" ? brightnessModule.headerText
                    : brightnessModule.external ? (brightnessModule.externalLevel ? "" : "no brightness control")
                    : brightnessModule.vertical && brightnessModule.vertical.auto && brightnessModule.vertical.auto.on ? "auto" : ""

                Primitives.T {
                    ink: card.ink
                    visible: !brightnessModule.external || brightnessModule.externalLevel
                    text: brightnessModule.registry && !brightnessModule.external && !brightnessModule.vertical ? "…" : Math.round(brightnessModule.shownLevel * 100) + "%"
                    numeric: true
                    size: "footnote"
                    tone: "muted"
                }
                // the disclosure: a ≥44px target at the trailing end.
                Item {
                    Layout.preferredWidth: 44
                    Layout.preferredHeight: 44
                    visible: brightnessModule.registry !== null
                    Symbols.Symbol {
                        anchors.centerIn: parent
                        width: 14; height: 14
                        name: "chevron.right"
                        pointSize: 11
                        color: card.ink.muted
                    }
                }
            }

            Controls.Slider {
                id: slider
                ink: card.ink
                holdEnabled: brightnessModule.holdEnabled
                onHeld: brightnessModule.held()
                Layout.fillWidth: true
                Layout.preferredHeight: 44
                minimumValue: brightnessModule.external ? 0 : brightnessModule.minimumBrightnessPercent / 100
                known: brightnessModule.levelKnown
                value: brightnessModule.shownLevel
                enabled: brightnessModule.external ? brightnessModule.externalLevel : !brightnessModule.registry || brightnessModule.vertical !== null
                target: brightnessModule.external ? brightnessModule.tile.output : ""
                onChangeEnd: function (val) {
                    if (brightnessModule.external) {
                        const r = brightnessModule.registry.invoke("displays", "setBrightness", { output: brightnessModule.tile.output, percent: Math.round(val * 100) });
                        brightnessModule.note = r && r.error ? brightnessModule.registry.failText("displays", "setBrightness", r.error) : "";
                        if (brightnessModule.note !== "") noteClear.restart();
                        return;
                    }
                    if (brightnessModule.registry) {
                        const r = brightnessModule.registry.invoke("display", "setBrightness", Math.max(brightnessModule.minimumBrightnessPercent, Math.round(val * 100)));
                        brightnessModule.note = r && r.error ? brightnessModule.registry.failText("display", "setBrightness", r.error) : "";
                        if (r && r.accepted) brightnessModule.mine = r.accepted;
                        if (brightnessModule.note !== "") noteClear.restart();
                        return;
                    }
                    let clampedValue = Math.max(brightnessModule.minimumBrightnessPercent / 100, val);
                    brightnessModule.brightness = clampedValue;
                    brightnessSetter.target = Math.max(brightnessModule.minimumBrightnessPercent, Math.round(clampedValue * 100)) + "%";
                    brightnessSetter.running = true;
                }
            }
        }
        // the header row (no switch on this card) is the short-tap disclosure.
        Controls.HoldArea {
            x: content.x
            y: content.y + header.y
            width: content.width
            height: header.height
            enabled: brightnessModule.registry !== null
            onClicked: brightnessModule.disclosed()
            holdEnabled: brightnessModule.holdEnabled
            onHeld: brightnessModule.held()
        }
    }
}
