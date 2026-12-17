import Quickshell
import Quickshell.Io
import QtQuick
import QtQuick.Layouts
import QtQuick.Window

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

    implicitHeight: modes.implicitHeight

    // reads run only while the control center is mapped: nothing shows the
    // battery anywhere else, and sysfs power_supply files don't notify
    // (upower isn't running here). FileView reads in-process, no children.
    readonly property bool shown: Window.window !== null && Window.window.visible
    onShownChanged: if (shown) { readBattery(); powerProfileReader.running = true }

    FileView { id: capacityFile; path: "/sys/class/power_supply/BAT0/capacity"; blockLoading: true; printErrors: false }
    FileView { id: statusFile; path: "/sys/class/power_supply/BAT0/status"; blockLoading: true; printErrors: false }
    FileView { id: powerFile; path: "/sys/class/power_supply/BAT0/power_now"; blockLoading: true; printErrors: false }

    // assignments are skipped when a value holds, so an unchanged poll
    // touches no binding and draws no frame.
    function readBattery() {
        capacityFile.reload();
        statusFile.reload();
        powerFile.reload();
        const percent = parseInt(capacityFile.text()) || 0;
        const status = (statusFile.text() || "unknown").trim().toLowerCase();
        const draw = Math.round((parseInt(powerFile.text()) || 0) / 100000) / 10;
        if (percent !== batteryPercent) batteryPercent = percent;
        if (status !== batteryStatus) batteryStatus = status;
        if (draw !== powerDraw) powerDraw = draw;
    }

    Timer {
        interval: 5000
        running: batteryModule.shown
        repeat: true
        onTriggered: batteryModule.readBattery()
    }

    Process {
        id: powerProfileReader
        command: ["bash", "-c", "set -e; cat /sys/firmware/acpi/platform_profile; cat /sys/devices/system/cpu/cpufreq/policy*/energy_performance_preference | sort -u; cat /sys/devices/system/cpu/cpufreq/boost /sys/devices/system/cpu/cpufreq/policy*/boost | sort -u; cat /sys/class/drm/card*/device/power_dpm_force_performance_level"]

        stdout: StdioCollector { id: profileOut }

        onExited: function(code, status) {
            const lines = profileOut.text.trim().split("\n");
            let next = "custom";
            if (code === 0 && lines.length === 4 && lines[2] === "1" && lines[3] === "auto") {
                if (lines[0] === "balanced" && lines[1] === "balance_power")
                    next = "balanced";
                else if (lines[0] === "performance" && lines[1] === "performance")
                    next = "performance";
                else if (lines[0] === "low-power" && lines[1] === "power")
                    next = "power-saver";
            }
            if (next !== currentPowerProfile) currentPowerProfile = next;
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

    // a 2×1 pill (docs/refs/12): glyph, battery % and status over the power
    // mode; tapping it opens the modes inline (an accordion until the picker).
    Primitives.Frame {
        id: card
        anchors.fill: parent
        material: "glass"
        // ControlCenter paints the five cards as one merged body.
        grouped: true
        padding: 0
        // a pill at rest (Frame caps at half the short side); open, a card.
        radius: batteryModule.expanded ? 32 : 44

        Controls.Accordion {
            id: modes
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.leftMargin: Design.Theme.t.cardPadding
            anchors.rightMargin: Design.Theme.t.cardPadding
            ink: card.ink
            // the content sits cardPadding in from the sides, not the frame's.
            outer: Object.assign({}, card.metrics, { padding: Design.Theme.t.cardPadding })
            stacked: true
            // the whole pill is the trigger while closed.
            rowHeight: 88
            symbol: batterySymbol(batteryPercent, batteryStatus)
            title: batteryPercent + "%"
            detail: profileLabel(currentPowerProfile) + (batteryStatus === "charging" ? " · charging" : "")
            expanded: batteryModule.expanded
            onToggled: function(next) { batteryModule.expanded = next }

            // status and draw, in the open card (the pill only has room for
            // the mode).
            Primitives.T {
                ink: card.ink
                text: batteryStatus + (powerDraw > 0 ? " · " + powerDraw.toFixed(1) + " W" : "")
                size: "footnote"
                tone: "muted"
                Layout.fillWidth: true
                Layout.preferredHeight: 28
                verticalAlignment: Text.AlignVCenter
            }

            Repeater {
                model: [
                    { id: "power-saver", symbol: "leaf.fill" },
                    { id: "balanced", symbol: "gauge.with.dots.needle.50percent" },
                    { id: "performance", symbol: "bolt.fill" }
                ]

                Controls.MenuItem {
                    ink: card.ink
                    outer: modes.outer
                    required property var modelData
                    Layout.fillWidth: true
                    implicitHeight: 44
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
