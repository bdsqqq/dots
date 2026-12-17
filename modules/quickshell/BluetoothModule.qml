import Quickshell
import Quickshell.Bluetooth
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
    readonly property bool bluetoothOn: adapter !== null && adapter.enabled
    property bool togglePending: false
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
    readonly property var pairedRows: paired.map(d => ({ mac: d.address, name: d.name }))
    onPairedRowsChanged: syncRows()
    Component.onCompleted: syncRows()

    function syncRows() {
        const rows = pairedRows;
        let same = rows.length === pairedDevicesModel.count;
        for (let i = 0; same && i < rows.length; i++) {
            const r = pairedDevicesModel.get(i);
            same = r.mac === rows[i].mac && r.name === rows[i].name;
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

    // the radio answers through enabledChanged; the timer only bounds a
    // request bluez never confirms.
    Connections {
        target: bluetoothModule.adapter
        function onEnabledChanged() { bluetoothModule.togglePending = false }
    }
    Timer {
        id: pendingExpiry
        interval: 5000
        running: bluetoothModule.togglePending
        onTriggered: bluetoothModule.togglePending = false
    }

    // discovery stops itself after 10s, as before.
    Timer {
        id: scanTimer
        interval: 10000
        running: bluetoothModule.scanning
        onTriggered: if (bluetoothModule.adapter) bluetoothModule.adapter.discovering = false
    }

    // ControlCenter draws the radio and its list in the connectivity tile.
    function togglePower() {
        if (togglePending || !adapter) return;
        togglePending = true;
        adapter.enabled = !adapter.enabled;
    }

    function toggleScan() {
        if (adapter) adapter.discovering = !adapter.discovering;
    }

    function toggleDevice(mac) {
        const d = deviceFor(mac);
        if (!d) return;
        d.connected ? d.disconnect() : d.connect();
    }
}
