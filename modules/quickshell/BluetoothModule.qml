import Quickshell
import Quickshell.Io
import QtQuick

Item {
    id: bluetoothModule

    // bluetooth state and actions, no paint: ControlCenter's connectivity
    // tile shows the radio, its status and the paired devices.
    readonly property alias devices: pairedDevicesModel
    property alias bluetoothOn: bluez.powered
    property alias togglePending: bluez.togglePending
    property alias connectedDevice: bluez.connectedDevice
    property alias connectedName: bluez.connectedName
    property alias scanning: bluez.scanning
    property bool expanded: false

    ListModel {
        id: pairedDevicesModel
    }


    Item {
        id: bluez

        readonly property string service: "org.bluez"
        readonly property string adapterPath: "/org/bluez/hci0"
        readonly property string adapterInterface: "org.bluez.Adapter1"
        property bool powered: false
        property bool togglePending: false
        property string connectedDevice: ""
        property string connectedName: ""
        property bool scanning: false
        property int connectionCheckIndex: 0

        function devicePath(mac) {
            return adapterPath + "/dev_" + mac.replace(/:/g, "_");
        }

        function refresh() {
            adapterPowered.running = true;
            pairedDevices.running = true;
        }

        function togglePower() {
            togglePending = true;
            setPower.running = true;
        }

        function connect(mac) {
            connectDevice.targetMac = mac;
            connectDevice.running = true;
        }

        function disconnect(mac) {
            disconnectDevice.targetMac = mac;
            disconnectDevice.running = true;
        }

        function startScan() {
            startDiscovery.running = true;
        }

        function stopScan() {
            scanTimer.running = false;
            stopDiscovery.running = true;
        }

        // a refresh collects the connected device here and publishes it once
        // every check has answered, so the tile keeps the old name meanwhile.
        property string checkedDevice: ""
        property string checkedName: ""

        function checkNextConnection() {
            if (connectionCheckIndex < pairedDevicesModel.count) {
                connectedState.targetMac = pairedDevicesModel.get(connectionCheckIndex).mac;
                connectedState.running = true;
            } else {
                connectedDevice = checkedDevice;
                connectedName = checkedName;
            }
        }

        Process {
            id: adapterPowered
            command: ["busctl", "get-property", bluez.service, bluez.adapterPath, bluez.adapterInterface, "Powered"]

            property string buffer: ""

            stdout: SplitParser {
                splitMarker: ""
                onRead: function(data) {
                    adapterPowered.buffer += data;
                }
            }

            onExited: function(code, status) {
                bluez.powered = code === 0 && adapterPowered.buffer.indexOf("true") !== -1;
                adapterPowered.buffer = "";
            }
        }

        Process {
            id: pairedDevices
            command: ["bash", "-lc", "for path in $(busctl tree org.bluez | sed -n 's/.*\\(\\/org\\/bluez\\/hci[0-9]\\/dev_[0-9A-Fa-f_]*\\).*/\\1/p' | sort -u); do paired=$(busctl get-property org.bluez \"$path\" org.bluez.Device1 Paired 2>/dev/null | awk '{print $2}'); [ \"$paired\" = true ] || continue; alias=$(busctl get-property org.bluez \"$path\" org.bluez.Device1 Alias 2>/dev/null | sed 's/^s \"//; s/\"$//'); mac=${path##*/dev_}; mac=${mac//_/:}; printf 'Device %s %s\\n' \"$mac\" \"$alias\"; done"]

            property string buffer: ""

            stdout: SplitParser {
                splitMarker: ""
                onRead: function(data) {
                    pairedDevices.buffer += data;
                }
            }

            onExited: function(code, status) {
                if (code === 0) {
                    let lines = pairedDevices.buffer.trim().split("\n");
                    let devices = [];
                    for (let i = 0; i < lines.length; i++) {
                        let match = lines[i].trim().match(/^Device\s+([0-9A-Fa-f:]+)\s+(.+)$/);
                        if (match) {
                            devices.push({ mac: match[1], name: match[2] });
                        }
                    }

                    pairedDevicesModel.clear();
                    bluez.checkedDevice = "";
                    bluez.checkedName = "";
                    for (let j = 0; j < devices.length; j++) {
                        pairedDevicesModel.append(devices[j]);
                    }

                    // with no devices this publishes "" right away.
                    bluez.connectionCheckIndex = 0;
                    bluez.checkNextConnection();
                }
                pairedDevices.buffer = "";
            }
        }

        Process {
            id: connectedState
            property string targetMac: ""
            command: ["bash", "-lc", "path=/org/bluez/hci0/dev_${0//:/_}; busctl get-property org.bluez \"$path\" org.bluez.Device1 Connected", targetMac]

            property string buffer: ""

            stdout: SplitParser {
                splitMarker: ""
                onRead: function(data) {
                    connectedState.buffer += data;
                }
            }

            onExited: function(code, status) {
                if (code === 0 && connectedState.buffer.indexOf("true") !== -1) {
                    bluez.checkedDevice = connectedState.targetMac;
                    bluez.checkedName = pairedDevicesModel.get(bluez.connectionCheckIndex)?.name ?? "";
                }
                connectedState.buffer = "";
                bluez.connectionCheckIndex++;
                bluez.checkNextConnection();
            }
        }

        Process {
            id: setPower
            command: ["busctl", "set-property", bluez.service, bluez.adapterPath, bluez.adapterInterface, "Powered", "b", bluez.powered ? "false" : "true"]
            onExited: function(code, status) {
                bluez.togglePending = false;
                bluez.refresh();
            }
        }

        Process {
            id: connectDevice
            property string targetMac: ""
            command: ["bash", "-lc", "path=/org/bluez/hci0/dev_${0//:/_}; busctl call org.bluez \"$path\" org.bluez.Device1 Connect", targetMac]
            onExited: function(code, status) {
                bluez.refresh();
            }
        }

        Process {
            id: disconnectDevice
            property string targetMac: ""
            command: ["bash", "-lc", "path=/org/bluez/hci0/dev_${0//:/_}; busctl call org.bluez \"$path\" org.bluez.Device1 Disconnect", targetMac]
            onExited: function(code, status) {
                bluez.connectedDevice = "";
                bluez.connectedName = "";
                bluez.refresh();
            }
        }

        Process {
            id: startDiscovery
            command: ["busctl", "call", bluez.service, bluez.adapterPath, bluez.adapterInterface, "StartDiscovery"]
            onExited: function(code, status) {
                if (code === 0) {
                    bluez.scanning = true;
                    scanTimer.running = true;
                }
            }
        }

        Process {
            id: stopDiscovery
            command: ["busctl", "call", bluez.service, bluez.adapterPath, bluez.adapterInterface, "StopDiscovery"]
            onExited: function(code, status) {
                bluez.scanning = false;
                bluez.refresh();
            }
        }

        Timer {
            id: scanTimer
            interval: 10000
            repeat: false
            onTriggered: bluez.stopScan()
        }
    }

    Timer {
        interval: 5000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: bluez.refresh()
    }

    // ControlCenter draws the radio and its list in the connectivity tile.
    function togglePower() {
        if (!togglePending) bluez.togglePower();
    }

    function toggleScan() {
        scanning ? bluez.stopScan() : bluez.startScan();
    }

    function toggleDevice(mac) {
        connectedDevice === mac ? bluez.disconnect(mac) : bluez.connect(mac);
    }
}
