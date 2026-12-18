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
    // the pill's actual tap target (not its transparent corners): the
    // expansion's catcher maps disclosures against it.
    property alias trigger: modes

    property int batteryPercent: 0
    property string batteryStatus: "unknown"
    property real powerDraw: 0.0
    property string currentPowerProfile: "custom"
    // input: ControlCenter's expansion shows this pill's modes.
    property bool expanded: false
    // driver: false (a control center with supplied providers) reads no
    // sysfs, runs no profile process or poll.
    // supplied: the battery vertical's state (verticals/battery.ts), shared
    // by every screen. while it's ready the pill renders it, not this
    // module's own reads: only the first attached module is written to and
    // refreshed (verticals/Registry.qml), so another screen's own fields
    // would lag a mode change. the fields above stay the provider's readback.
    property bool driver: true
    property var supplied: null
    readonly property int shownPercent: supplied ? supplied.percent : batteryPercent
    readonly property string shownStatus: supplied ? supplied.status : batteryStatus
    readonly property string shownProfile: supplied ? (supplied.profile ?? "custom") : currentPowerProfile
    signal toggled(bool next)

    // the modes the expansion lists, and the setter it calls.
    readonly property var profiles: [
        { id: "power-saver", symbol: "leaf.fill" },
        { id: "balanced", symbol: "gauge.with.dots.needle.50percent" },
        { id: "performance", symbol: "bolt.fill" }
    ]
    function setProfile(id) {
        if (!driver || currentPowerProfile === id) return
        powerProfileSetter.targetProfile = id
        powerProfileSetter.running = true
    }

    implicitHeight: modes.implicitHeight

    // reads run only while the control center is mapped: nothing shows the
    // battery anywhere else, and sysfs power_supply files don't notify
    // (upower isn't running here). FileView reads in-process, no children.
    // reload() is asynchronous once a file has loaded, so values are adopted
    // in onLoaded, never right after reload(). on open the read is waited for
    // (waitForJob emits loaded synchronously), so the first frame shows this
    // read, not the sample from the last time the panel was open.
    readonly property bool shown: Window.window !== null && Window.window.visible
    onShownChanged: if (shown && driver) { readBattery(true); powerProfileReader.running = true }

    FileView { id: capacityFile; path: !batteryModule.driver ? "" : "/sys/class/power_supply/BAT0/capacity"; printErrors: false; onLoaded: batteryModule.adopt(); onLoadFailed: batteryModule.adopt() }
    FileView { id: statusFile; path: !batteryModule.driver ? "" : "/sys/class/power_supply/BAT0/status"; printErrors: false; onLoaded: batteryModule.adopt(); onLoadFailed: batteryModule.adopt() }
    FileView { id: powerFile; path: !batteryModule.driver ? "" : "/sys/class/power_supply/BAT0/power_now"; printErrors: false; onLoaded: batteryModule.adopt(); onLoadFailed: batteryModule.adopt() }

    // files still loading since the last readBattery(): the three values are
    // adopted together, once all of them landed.
    property int loading: 0
    function readBattery(wait) {
        if (!driver) return;
        loading = 3;
        const files = [capacityFile, statusFile, powerFile];
        for (let i = 0; i < files.length; i++) {
            files[i].reload();
            if (wait) files[i].waitForJob();
        }
    }
    // assignments are skipped when a value holds, so an unchanged poll
    // touches no binding and draws no frame.
    function adopt() {
        if (loading > 0 && --loading > 0) return;
        const percent = parseInt(capacityFile.text()) || 0;
        const status = (statusFile.text() || "unknown").trim().toLowerCase();
        const draw = Math.round((parseInt(powerFile.text()) || 0) / 100000) / 10;
        if (percent !== batteryPercent) batteryPercent = percent;
        if (status !== batteryStatus) batteryStatus = status;
        if (draw !== powerDraw) powerDraw = draw;
        if (Quickshell.env("QS_TEST_LOG")) console.log("battery adopt", percent, status, draw, Date.now());
    }

    Timer {
        interval: 5000
        running: batteryModule.shown && batteryModule.driver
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
            symbol: batterySymbol(shownPercent, shownStatus)
            title: shownPercent + "%"
            detail: profileLabel(shownProfile) + (shownStatus === "charging" ? " · charging" : "")
            // the modes open in ControlCenter's expansion layer, over the grid.
            expanded: batteryModule.expanded
            onToggled: function(next) { batteryModule.toggled(next) }
        }
    }
}
