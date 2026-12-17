import Quickshell
import Quickshell.Io
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

Item {
    id: batteryModule

    // the card's frame, for ControlCenter's merged glass: its geometry is this
    // item's, its metrics the card's resolved radii.
    property alias frame: card

    property int batteryPercent: 0
    property string batteryStatus: "unknown"
    property real powerDraw: 0.0
    property string currentPowerProfile: "custom"
    property bool expanded: false

    implicitHeight: card.implicitHeight
    Layout.fillWidth: true

    Process {
        id: batteryReader
        command: ["cat", "/sys/class/power_supply/BAT0/capacity", "/sys/class/power_supply/BAT0/status", "/sys/class/power_supply/BAT0/power_now"]

        property string buffer: ""

        stdout: SplitParser {
            splitMarker: ""
            onRead: function(data) {
                batteryReader.buffer += data;
            }
        }

        onExited: function(code, status) {
            if (code === 0) {
                let lines = batteryReader.buffer.trim().split("\n");
                if (lines.length >= 2) {
                    batteryPercent = parseInt(lines[0]) || 0;
                    batteryStatus = lines[1].toLowerCase();
                    if (lines.length >= 3) {
                        let powerMicrowatts = parseInt(lines[2]) || 0;
                        powerDraw = powerMicrowatts / 1000000.0;
                    }
                }
            }
            batteryReader.buffer = "";
        }
    }

    Process {
        id: powerProfileReader
        command: ["bash", "-c", "set -e; cat /sys/firmware/acpi/platform_profile; cat /sys/devices/system/cpu/cpufreq/policy*/energy_performance_preference | sort -u; cat /sys/devices/system/cpu/cpufreq/boost /sys/devices/system/cpu/cpufreq/policy*/boost | sort -u; cat /sys/class/drm/card*/device/power_dpm_force_performance_level"]

        property string buffer: ""

        stdout: SplitParser {
            splitMarker: ""
            onRead: function(data) {
                powerProfileReader.buffer += data;
            }
        }

        onExited: function(code, status) {
            let lines = powerProfileReader.buffer.trim().split("\n");
            currentPowerProfile = "custom";
            if (code === 0 && lines.length === 4 && lines[2] === "1" && lines[3] === "auto") {
                if (lines[0] === "balanced" && lines[1] === "balance_power")
                    currentPowerProfile = "balanced";
                else if (lines[0] === "performance" && lines[1] === "performance")
                    currentPowerProfile = "performance";
                else if (lines[0] === "low-power" && lines[1] === "power")
                    currentPowerProfile = "power-saver";
            }
            powerProfileReader.buffer = "";
        }
    }

    Process {
        id: powerProfileSetter
        property string targetProfile: "balanced"
        command: ["systemctl", "start", "legion-power-profile@" + targetProfile + ".service"]

        onExited: function(code, status) {
            powerProfileReader.running = true;
        }
    }

    Timer {
        interval: 5000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: {
            batteryReader.running = true;
            powerProfileReader.running = true;
        }
    }

    function profileLabel(id) {
        switch (id) {
            case "power-saver": return "low power";
            case "balanced": return "balanced";
            case "performance": return "performance";
            default: return id;
        }
    }

    // apple's battery levels round to the nearest quarter, like the macOS menu bar.
    function batterySymbol(percent, status) {
        if (status === "charging") return "battery.100percent.bolt";
        if (percent >= 88) return "battery.100percent";
        if (percent >= 63) return "battery.75percent";
        if (percent >= 38) return "battery.50percent";
        if (percent >= 13) return "battery.25percent";
        return "battery.0percent";
    }

    Primitives.Frame {
        id: card
        anchors.fill: parent
        material: "glass"
        // ControlCenter paints the five cards as one merged body.
        grouped: true

        ColumnLayout {
            id: contentColumn
            anchors.fill: parent
            spacing: Design.Theme.t.space1

            Controls.CardHeader {
                ink: card.ink
                symbol: batterySymbol(batteryPercent, batteryStatus)
                title: "battery"
                detail: batteryStatus + (powerDraw > 0 ? " · " + powerDraw.toFixed(1) + " W" : "")

                Primitives.T {
                    ink: card.ink
                    text: batteryPercent + "%"
                    numeric: true
                    size: "footnote"
                    tone: "muted"
                }
            }

            Controls.Accordion {
                ink: card.ink
                outer: card.metrics
                Layout.fillWidth: true
                title: "power mode"
                detail: profileLabel(currentPowerProfile)
                expanded: batteryModule.expanded
                onToggled: function(next) { batteryModule.expanded = next }

                Repeater {
                    model: [
                        { id: "power-saver", symbol: "leaf.fill" },
                        { id: "balanced", symbol: "gauge.with.dots.needle.50percent" },
                        { id: "performance", symbol: "bolt.fill" }
                    ]

                    Controls.MenuItem {
                        ink: card.ink
                        outer: card.metrics
                        required property var modelData
                        Layout.fillWidth: true
                        label: profileLabel(modelData.id)
                        symbol: modelData.symbol
                        checked: currentPowerProfile === modelData.id
                        onSelected: {
                            if (currentPowerProfile !== modelData.id) {
                                powerProfileSetter.targetProfile = modelData.id;
                                powerProfileSetter.running = true;
                            }
                        }
                    }
                }
            }
        }
    }
}
