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
    // a long press on the pill (Accordion.holdEnabled).
    signal held()
    property bool holdEnabled: false

    // the modes the expansion lists, and the setter it calls.
    readonly property var profiles: [
        { id: "power-saver", symbol: "leaf.fill" },
        { id: "balanced", symbol: "gauge.with.dots.needle.50percent" },
        { id: "performance", symbol: "bolt.fill" }
    ]
    // how `request` went: "" once the mode was read after its unit, else what
    // systemd said of it.
    signal profileSet(string request, string why)
    // false: not started, the one before is still at it.
    function setProfile(request, id) {
        if (!driver || powerProfileSetter.running) return false
        powerProfileSetter.request = request
        powerProfileSetter.targetProfile = id
        powerProfileSetter.running = true
        return true
    }
    // `request`: whose write this reading follows, "" for none.
    function readProfile(request) {
        if (request !== "") powerProfileReader.after = request
        // one that runs may have read before the write.
        if (powerProfileReader.running) powerProfileReader.again = true
        else powerProfileReader.running = true
    }

    implicitHeight: modes.implicitHeight

    // reads run only while a battery card shows somewhere (the holds below).
    // FileView reads in-process; reload() is asynchronous once a file has
    // loaded, so values are adopted in onLoaded. percent and status follow
    // the kernel's power_supply change uevents (one per capacity step and on
    // plug/unplug) through one udevadm monitor meanwhile, so an idle open
    // panel reads nothing. power_now doesn't notify: it's sampled every 5s,
    // only while a battery detail (the one place it shows) is open. the reads
    // start together and are waited for once, so the first frame shows them,
    // not the values from the last time.
    // watched / drawWatched: set by the battery vertical's provider on the
    // module it reads, while any screen's battery card shows (watched) or
    // any battery detail card does (both). the registry reads only the first
    // attached module, so another output's card or detail relies on these,
    // not on that output's own reads. driver: false gates every read,
    // process and monitor below.
    property bool watched: false
    property bool drawWatched: false
    readonly property bool live: driver && (watched || drawWatched)
    readonly property bool drawShown: driver && drawWatched
    onLiveChanged: if (live) { read([capacityFile, statusFile]); readProfile("") }
    onDrawShownChanged: {
        powerFile.path = drawShown ? "/sys/class/power_supply/BAT0/power_now" : "";
        if (drawShown) powerFile.waitForJob();
    }

    FileView { id: capacityFile; path: batteryModule.driver ? "/sys/class/power_supply/BAT0/capacity" : ""; printErrors: false; onLoaded: batteryModule.adopt(capacityFile) }
    FileView { id: statusFile; path: batteryModule.driver ? "/sys/class/power_supply/BAT0/status" : ""; printErrors: false; onLoaded: batteryModule.adopt(statusFile) }
    // reload() only rereads a file that's loaded, so power_now's path is set
    // only while it shows (onDrawShownChanged): setting it loads the file.
    FileView { id: powerFile; printErrors: false; onLoaded: batteryModule.adopt(powerFile) }

    function read(files) {
        if (!driver) return;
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
        running: batteryModule.live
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
        onTriggered: if (batteryModule.driver) powerFile.reload()
    }

    Process {
        id: powerProfileReader
        property string after: ""
        property bool again: false
        // one line each, or more where files disagree, which is "custom". bash's
        // own read: a cat and a sort for each cost three times the rest.
        command: ["bash", "-c", `
            each() { local f v seen=$'\\n'; for f; do v=; { IFS= read -r v < "$f"; } 2>/dev/null || [[ $v ]] || continue; [[ $seen == *$'\\n'"$v"$'\\n'* ]] || { echo "$v"; seen+=$v$'\\n'; }; done; }
            all() { local f v; for f; do IFS= read -r v < "$f" || return 1; echo "$v"; done; }
            set -e; c=/sys/devices/system/cpu/cpufreq
            all /sys/firmware/acpi/platform_profile
            each $c/policy*/energy_performance_preference
            each $c/boost $c/policy*/boost
            all /sys/class/drm/card*/device/power_dpm_force_performance_level`]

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
            if (again) {
                again = false;
                Qt.callLater(() => batteryModule.readProfile(""));
            } else if (after !== "") {
                const request = after;
                after = "";
                batteryModule.profileSet(request, "");
            }
        }
    }

    Process {
        id: powerProfileSetter
        property string targetProfile: "balanced"
        property string request: ""
        property int code: -1
        command: ["systemctl", "start", "legion-power-profile@" + targetProfile + ".service"]

        stderr: StdioCollector { id: setError }
        onExited: function(code, status) { powerProfileSetter.code = status === 0 ? code : -1 }
        // one that can't start only says this.
        onRunningChanged: {
            if (running) { code = -1; return }
            // a failed unit may have set some of it.
            batteryModule.readProfile(code === 0 ? request : "");
            if (code !== 0) batteryModule.profileSet(request, setError.text.trim() || "systemctl exited " + code);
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
            known: supplied !== null
            symbol: batterySymbol(shownPercent, shownStatus)
            title: shownPercent + "%"
            detail: profileLabel(shownProfile) + (shownStatus === "charging" ? " · charging" : "")
            // the modes open in ControlCenter's expansion layer, over the grid.
            expanded: batteryModule.expanded
            onToggled: function(next) { batteryModule.toggled(next) }
            holdEnabled: batteryModule.holdEnabled
            onHeld: batteryModule.held()
        }
    }
}
