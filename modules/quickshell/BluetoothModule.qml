import Quickshell
import Quickshell.Bluetooth
import Quickshell.Io
import QtQuick

Item {
    id: bluetoothModule

    // bluetooth state and actions, no paint: ControlCenter's connectivity
    // tile shows the radio, its status and the paired devices.
    //
    // event-driven: Quickshell.Bluetooth mirrors bluez over dbus, so nothing
    // runs between changes (the old busctl poll spawned ~20 processes every
    // 5s, open or not).
    readonly property alias devices: pairedDevicesModel
    readonly property var adapter: Bluetooth.defaultAdapter
    // the radio as bluez reports it. Quickshell's `enabled` setter caches the
    // new value before the D-Bus write and only logs a refusal, so the power
    // toggle goes through busctl (`powerScript`) and this holds the read-back
    // value while that request runs.
    readonly property bool bluetoothOn: adapter !== null && (powerRun !== null ? powerReadback : adapter.enabled)
    readonly property bool togglePending: powerRun !== null && powerReadback !== powerTarget
    property var powerRun: null
    property bool powerTarget: false
    property bool powerReadback: false
    readonly property bool scanning: adapter !== null && adapter.discovering
    property bool expanded: false

    // paired devices, newest bluez order; re-evaluates on add/remove and on
    // each device's paired/name/connected change.
    readonly property var paired: {
        const out = [];
        const all = Bluetooth.devices.values;
        for (let i = 0; i < all.length; i++) {
            const d = all[i];
            if (d.paired) out.push(d);
        }
        return out;
    }
    readonly property var connected: {
        for (let i = 0; i < paired.length; i++) {
            if (paired[i].connected) return paired[i];
        }
        return null;
    }
    readonly property string connectedDevice: connected ? connected.address : ""
    readonly property string connectedName: connected ? connected.name : ""

    // the tile's Repeater reads model.mac / model.name; the ListModel only
    // changes when the paired set or a name does.
    // battery: 0..100, or -1 when the device doesn't report one (ListModel
    // roles keep one type).
    readonly property var pairedRows: paired.map(d => ({ mac: d.address, name: d.name, connected: d.connected, battery: d.batteryAvailable ? Math.round(d.battery * 100) : -1 }))
    onPairedRowsChanged: syncRows()
    Component.onCompleted: syncRows()

    function syncRows() {
        const rows = pairedRows;
        let same = rows.length === pairedDevicesModel.count;
        for (let i = 0; same && i < rows.length; i++) {
            const r = pairedDevicesModel.get(i);
            same = r.mac === rows[i].mac && r.name === rows[i].name && r.connected === rows[i].connected && r.battery === rows[i].battery;
        }
        if (same) return;
        pairedDevicesModel.clear();
        for (let j = 0; j < rows.length; j++) pairedDevicesModel.append(rows[j]);
    }

    ListModel {
        id: pairedDevicesModel
    }

    function deviceFor(mac) {
        for (let i = 0; i < paired.length; i++) {
            if (paired[i].address === mac) return paired[i];
        }
        return null;
    }

    // ---- power: one busctl run per request. Set Powered, then Get until it
    // matches or ~3s pass; each line is "<request> read|final|error <value>".
    // a refusal or a never-confirmed write reads back the old state.
    // $1 request id, $2 adapter object path, $3 true|false, $4 the value before.
    readonly property string powerScript: [
        "a=\"org.bluez $2 org.bluez.Adapter1 Powered\"",
        "if ! out=$(busctl set-property $a b \"$3\" 2>&1); then v=$(busctl get-property $a | cut -d' ' -f2); echo \"$1 error ${v:-$4} $(printf '%s' \"$out\" | tr '\\n' ' ')\"; exit 0; fi",
        "i=0; while :; do v=$(busctl get-property $a | cut -d' ' -f2) || { echo \"$1 error $4\"; exit 0; }",
        "  [ \"$v\" = \"$3\" ] && { echo \"$1 final $v\"; exit 0; }",
        "  i=$((i+1)); [ $i -ge 12 ] && { echo \"$1 final $v\"; exit 0; }",
        "  echo \"$1 read $v\"; sleep 0.25; done"
    ].join("\n")
    property int powerRequests: 0
    property Component powerRunner: Process {
        id: run
        property string request: ""
        stdout: SplitParser {
            onRead: function(line) { bluetoothModule.onPowerLine(run, line) }
        }
        onExited: bluetoothModule.endPower(run)
    }
    function onPowerLine(run, line) {
        if (powerRun !== run) return;
        const parts = line.trim().split(" ");
        if (parts.length < 3 || parts[0] !== run.request) return;
        const v = parts[2] === "true";
        if (v !== powerReadback) powerReadback = v;
        if (parts[1] === "error") console.warn("bluetooth: power write refused: " + parts.slice(3).join(" "));
        refusedWhy = parts.slice(3).join(" ");
        // a refusal, or a final read that never matched: the request failed.
        if (parts[1] !== "read" && v !== powerTarget) powerRefused(run.request);
        if (parts[1] !== "read") settlePower();
    }
    function endPower(run) {
        // a run that's no longer current was already let go by finishPower.
        if (powerRun === run) settlePower();
    }
    // a final line settles the request: the read-back value holds until the
    // adapter's own value agrees (bluez's PropertiesChanged may trail the
    // Get), then the run goes at once. `settleTimer` caps that wait.
    property bool powerSettled: false
    function settlePower() {
        if (powerRun === null) return;
        powerSettled = true;
        if (adapter && adapter.enabled === powerReadback) finishPower();
        else if (!settleTimer.running) settleTimer.restart();
    }
    function finishPower() {
        settleTimer.stop();
        const run = powerRun;
        powerRun = null;
        powerSettled = false;
        if (run) { run.running = false; Qt.callLater(() => run.destroy()); }
    }
    Connections {
        target: bluetoothModule.adapter
        function onEnabledChanged() {
            if (bluetoothModule.powerSettled && bluetoothModule.adapter.enabled === bluetoothModule.powerReadback)
                bluetoothModule.finishPower();
        }
    }
    Timer {
        id: settleTimer
        interval: 500
        onTriggered: bluetoothModule.finishPower()
    }
    // a busctl that never answers: the request settles on the last read-back.
    Timer {
        interval: 4000
        running: bluetoothModule.powerRun !== null
        onTriggered: bluetoothModule.settlePower()
    }

    // discovery stops itself after 10s, as before.
    Timer {
        id: scanTimer
        interval: 10000
        running: bluetoothModule.scanning
        onTriggered: if (bluetoothModule.adapter) bluetoothModule.adapter.discovering = false
    }

    // ControlCenter draws the radio and its list in the connectivity tile.
    // a tap while a request is still unconfirmed is dropped; once the
    // read-back agrees with the target (even while the adapter's own value
    // trails), the next tap starts from the shown state at once.
    function togglePower() {
        if (!adapter || togglePending) return;
        const current = bluetoothOn;
        if (powerRun !== null) finishPower();
        const next = !current;
        powerTarget = next;
        powerReadback = current;
        const request = "bt" + (++powerRequests);
        powerRun = powerRunner.createObject(bluetoothModule, {
            request: request,
            command: ["sh", "-c", powerScript, "bt-power", request, adapter.dbusPath, next ? "true" : "false", next ? "false" : "true"]
        });
        powerRun.running = true;
    }

    function toggleScan() {
        if (adapter) adapter.discovering = !adapter.discovering;
    }

    // absolute writes, for verticals/BluetoothProvider.qml. setPower returns
    // the power run's request id ("" when none started: no adapter, an
    // unconfirmed run in flight, or the shown state already is `on`);
    // powerRefused names it when bluez refuses or never matches. a confirmed
    // run whose adapter value still trails is no longer in flight: the shown
    // state (`bluetoothOn`) is the read-back, and a new request starts from it.
    signal powerRefused(string request)
    // bluez's own words for it, or "".
    property string refusedWhy: ""
    function setPower(on) {
        if (!adapter || togglePending || bluetoothOn === on) return "";
        togglePower();
        return powerRun ? powerRun.request : "";
    }
    function setDeviceConnected(mac, on) {
        const d = deviceFor(mac);
        if (!d) return false;
        if (d.connected !== on) on ? d.connect() : d.disconnect();
        return true;
    }

    function toggleDevice(mac) {
        const d = deviceFor(mac);
        if (!d) return;
        d.connected ? d.disconnect() : d.connect();
    }
}
