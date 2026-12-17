import Quickshell
import Quickshell.Io
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

Item {
    id: networkModule

    // the card's frame, for ControlCenter's merged glass: its geometry is this
    // item's, its metrics the card's resolved radii.
    property alias frame: card

    property bool wifiEnabled: true
    property bool wifiTogglePending: false
    property string currentSSID: "disconnected"
    property var networkList: []
    property string connectingTo: ""
    property bool expanded: false

    implicitWidth: parent ? parent.width : 248
    implicitHeight: card.implicitHeight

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
                symbol: wifiEnabled ? "wifi" : "wifi.slash"
                symbolValue: wifiEnabled && currentSSID !== "disconnected" ? -1 : 0
                title: "wi-fi"
                detail: (wifiEnabled && currentSSID !== "disconnected") ? currentSSID : (wifiEnabled ? "not connected" : "off")

                Controls.Switch {
                    ink: card.ink
                    checked: wifiEnabled
                    disabled: wifiTogglePending
                    onToggled: function(next) {
                        wifiTogglePending = true;
                        toggleWifi.enabling = next;
                        toggleWifi.running = true;
                    }
                }
            }

            Controls.Accordion {
                ink: card.ink
                outer: card.metrics
                Layout.fillWidth: true
                title: "networks"
                expanded: networkModule.expanded
                disabled: !wifiEnabled
                onToggled: function(next) { networkModule.expanded = next }

                ColumnLayout {
                    id: networkListContainer
                    Layout.fillWidth: true
                    spacing: 0

                    // at most six networks: the strongest, already sorted.
                    Repeater {
                        model: wifiEnabled ? networkList.slice(0, 6) : []

                        Controls.MenuItem {
                            id: networkRow
                            ink: card.ink
                            outer: card.metrics
                            required property var modelData
                            Layout.fillWidth: true
                            label: networkModule.connectingTo === modelData.ssid ? "connecting…" : modelData.ssid
                            // wifi's bars light up with the signal, like the macOS menu.
                            symbol: "wifi"
                            symbolValue: modelData.signal / 100
                            checked: networkModule.currentSSID === modelData.ssid

                            onSelected: {
                                if (networkModule.currentSSID !== modelData.ssid && networkModule.connectingTo === "") {
                                    networkModule.connectingTo = modelData.ssid;
                                    connectNetwork.targetSSID = modelData.ssid;
                                    connectNetwork.running = true;
                                }
                            }
                        }
                    }

                    Primitives.T {
                        id: scanStatus
                        ink: card.ink
                        visible: wifiEnabled && networkList.length === 0
                        text: "searching…"
                        tone: "muted"
                        size: "footnote"
                        Layout.preferredHeight: Design.Theme.t.rowHeight
                        verticalAlignment: Text.AlignVCenter
                    }
                }
            }
        }
    }
}
