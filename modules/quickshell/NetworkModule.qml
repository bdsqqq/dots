import Quickshell
import Quickshell.Io
import QtQuick

Item {
    id: networkModule

    // wi-fi state and actions, no paint: ControlCenter's connectivity tile
    // shows the radio, its status and the network list (docs/MATERIAL.md,
    // "control center · 1280×800 landscape").
    property bool wifiEnabled: true
    property bool wifiTogglePending: false
    property string currentSSID: "disconnected"
    property var networkList: []
    property string connectingTo: ""
    property bool expanded: false


    Process {
        id: scanNetworks
        command: ["nmcli", "-t", "-f", "SSID,SIGNAL,SECURITY", "device", "wifi", "list"]

        property string buffer: ""

        stdout: SplitParser {
            splitMarker: ""
            onRead: function(data) {
                scanNetworks.buffer += data;
            }
        }

        onExited: function(code, status) {
            if (code === 0) {
                let lines = scanNetworks.buffer.trim().split("\n");
                let networks = [];
                let seen = {};
                for (let i = 0; i < lines.length; i++) {
                    let parts = lines[i].split(":");
                    if (parts[0] && !seen[parts[0]]) {
                        seen[parts[0]] = true;
                        networks.push({
                            ssid: parts[0],
                            signal: parseInt(parts[1]) || 0,
                            security: parts[2] || ""
                        });
                    }
                }
                networks.sort((a, b) => b.signal - a.signal);
                networkList = networks;
            }
            scanNetworks.buffer = "";
        }
    }

    Process {
        id: getActiveConnection
        command: ["nmcli", "-t", "-f", "NAME,TYPE,DEVICE", "connection", "show", "--active"]

        property string buffer: ""

        stdout: SplitParser {
            splitMarker: ""
            onRead: function(data) {
                getActiveConnection.buffer += data;
            }
        }

        onExited: function(code, status) {
            if (code === 0) {
                let lines = getActiveConnection.buffer.trim().split("\n");
                for (let i = 0; i < lines.length; i++) {
                    let parts = lines[i].split(":");
                    if (parts[1] === "802-11-wireless") {
                        currentSSID = parts[0];
                        getActiveConnection.buffer = "";
                        return;
                    }
                }
                currentSSID = "disconnected";
            }
            getActiveConnection.buffer = "";
        }
    }

    Process {
        id: wifiRadioStatus
        command: ["nmcli", "-t", "-f", "WIFI", "radio"]

        property string buffer: ""

        stdout: SplitParser {
            splitMarker: ""
            onRead: function(data) {
                wifiRadioStatus.buffer += data;
            }
        }

        onExited: function(code, status) {
            if (code === 0) {
                wifiEnabled = wifiRadioStatus.buffer.trim() === "enabled";
                if (!wifiEnabled) {
                    currentSSID = "disconnected";
                    networkList = [];
                }
            }
            wifiRadioStatus.buffer = "";
        }
    }

    Process {
        id: toggleWifi
        property bool enabling: true
        command: ["nmcli", "radio", "wifi", enabling ? "on" : "off"]
        onExited: function(code, status) {
            wifiTogglePending = false;
            wifiRadioStatus.running = true;
            if (code === 0 && enabling) {
                pollTimer.restart();
                scanNetworks.running = true;
            }
        }
    }

    Process {
        id: connectNetwork
        property string targetSSID: ""
        command: ["nmcli", "device", "wifi", "connect", targetSSID]
        onExited: function(code, status) {
            connectingTo = "";
            getActiveConnection.running = true;
        }
    }

    Timer {
        id: pollTimer
        interval: 10000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: {
            wifiRadioStatus.running = true;
            if (wifiEnabled && !wifiTogglePending) {
                scanNetworks.running = true;
                getActiveConnection.running = true;
            }
        }
    }


    // ControlCenter draws the radio and its list in the connectivity tile.
    function setWifi(next) {
        if (wifiTogglePending) return;
        wifiTogglePending = true;
        toggleWifi.enabling = next;
        toggleWifi.running = true;
    }

    function connectTo(ssid) {
        if (currentSSID !== ssid && connectingTo === "") {
            connectingTo = ssid;
            connectNetwork.targetSSID = ssid;
            connectNetwork.running = true;
        }
    }
}
