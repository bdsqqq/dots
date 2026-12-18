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
    // input: ControlCenter's expansion shows this pill's modes.
    property bool expanded: false
    signal toggled(bool next)

    // the modes the expansion lists, and the setter it calls.
    readonly property var profiles: [
        { id: "power-saver", symbol: "leaf.fill" },
        { id: "balanced", symbol: "gauge.with.dots.needle.50percent" },
        { id: "performance", symbol: "bolt.fill" }
    ]
    function setProfile(id) {
        if (currentPowerProfile === id) return
        powerProfileSetter.targetProfile = id
        powerProfileSetter.running = true
    }

    implicitHeight: modes.implicitHeight

    // reads run only while the control center is mapped: nothing shows the
    // battery anywhere else. FileView reads in-process; reload() is
    // asynchronous once a file has loaded, so values are adopted in onLoaded.
    // percent and status follow the kernel's power_supply change uevents
    // (one per capacity step and on plug/unplug) through one udevadm monitor
    // while open, so an idle open panel reads nothing. power_now doesn't
    // notify: it's sampled every 5s, only while the battery expansion (the
    // one place it shows) is open. on open, or when the expansion opens, the
    // reads start together and are waited for once, so the first frame shows
    // them, not the values from the last time the panel was open.
    readonly property bool shown: Window.window !== null && Window.window.visible
    readonly property bool drawShown: shown && expanded
    onShownChanged: if (shown) { read([capacityFile, statusFile]); powerProfileReader.running = true }
    onDrawShownChanged: {
        powerFile.path = drawShown ? "/sys/class/power_supply/BAT0/power_now" : "";
        if (drawShown) powerFile.waitForJob();
    }

    FileView { id: capacityFile; path: "/sys/class/power_supply/BAT0/capacity"; printErrors: false; onLoaded: batteryModule.adopt(capacityFile) }
    FileView { id: statusFile; path: "/sys/class/power_supply/BAT0/status"; printErrors: false; onLoaded: batteryModule.adopt(statusFile) }
    // reload() only rereads a file that's loaded, so power_now's path is set
    // only while it shows (onDrawShownChanged): setting it loads the file.
    FileView { id: powerFile; printErrors: false; onLoaded: batteryModule.adopt(powerFile) }

    function read(files) {
        for (let i = 0; i < files.length; i++) files[i].reload();
        for (let j = 0; j < files.length; j++) files[j].waitForJob();
    }
    // assignments are skipped when a value holds, so an unchanged read
    // touches no binding and draws no frame.
    function adopt(file) {
        const text = file.text();
        if (file === capacityFile) {
            const percent = parseInt(text) || 0;
            if (percent !== batteryPercent) batteryPercent = percent;
        } else if (file === statusFile) {
            const status = (text || "unknown").trim().toLowerCase();
            if (status !== batteryStatus) batteryStatus = status;
        } else {
            const draw = Math.round((parseInt(text) || 0) / 100000) / 10;
            if (draw !== powerDraw) powerDraw = draw;
        }
        if (Quickshell.env("QS_TEST_LOG")) console.log("battery read", file.path, text.trim(), Date.now());
    }

    Process {
        id: supplyEvents
        running: batteryModule.shown
        command: ["udevadm", "monitor", "--kernel", "--subsystem-match=power_supply"]
        stdout: SplitParser {
            onRead: function(line) {
                if (line.indexOf(" change ") < 0) return;
                capacityFile.reload();
                statusFile.reload();
            }
        }
    }

    Timer {
        interval: 5000
        running: batteryModule.drawShown
        repeat: true
        onTriggered: powerFile.reload()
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
    // mode; tapping it opens the modes in ControlCenter's expansion layer.
    Primitives.Frame {
        id: card
        anchors.fill: parent
        material: "glass"
        // ControlCenter paints the five cards as one merged body.
        grouped: true
        padding: 0
        // a pill (Frame caps at half the short side); the expansion's card
        // morphs its own radius.
        radius: 44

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
            // the modes open in ControlCenter's expansion layer, over the grid.
            expanded: batteryModule.expanded
            onToggled: function(next) { batteryModule.toggled(next) }
        }
    }
}
