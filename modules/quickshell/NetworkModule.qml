// NetworkModule.qml
// the wi-fi provider: headless, one per shell (verticals/Registry.qml owns it).
// reads Quickshell.Networking's network objects into a plain `readback`, and
// runs whatever verticals/wifi.ts already checked. no polling: the readback
// is a binding over NetworkManager's live objects, so it re-evaluates when
// they change. see docs/CONTROLS.md, "the vertical owns behavior".
//
// provider contract (what Registry.qml uses):
//   readback   plain data; verticals/wifi.ts `adopt` turns it into state
//   dispatch(op, target)   start a checked request; returns nothing
//   failed(reason)         the driver refused or errored

import Quickshell
import Quickshell.Networking
import QtQuick

QtObject {
    id: provider

    signal failed(string reason)

    // WifiSecurityType's enum, in declaration order (quickshell 0.3.2).
    readonly property var securityNames: ["Wpa3SuiteB192", "Sae", "Wpa2Eap", "Wpa2Psk", "WpaEap", "WpaPsk", "StaticWep", "DynamicWep", "Leap", "Owe", "Open", "Unknown"]

    readonly property var device: {
        const list = Networking.devices.values
        for (let i = 0; i < list.length; i++) {
            if (list[i] && list[i].type === DeviceType.Wifi) return list[i]
        }
        return null
    }

    // touching Networking here also starts its backend, which is lazy.
    readonly property var readback: {
        const d = device
        const nets = []
        const objects = d && d.networks ? d.networks.values : []
        for (let i = 0; i < objects.length; i++) {
            const n = objects[i]
            if (!n) continue
            nets.push({
                name: n.name,
                signal: n.signalStrength,
                security: securityNames[n.security] ?? "Unknown",
                known: n.known,
                connected: n.connected,
                connecting: n.state === ConnectionState.Connecting
            })
        }
        return {
            backend: Networking.backend !== NetworkBackendType.None,
            device: d !== null,
            enabled: Networking.wifiEnabled,
            hardware: Networking.wifiHardwareEnabled,
            scanning: d ? d.scannerEnabled : false,
            networks: nets
        }
    }

    function networkNamed(name: string): var {
        const objects = device && device.networks ? device.networks.values : []
        for (let i = 0; i < objects.length; i++) {
            if (objects[i] && objects[i].name === name) return objects[i]
        }
        return null
    }

    // the network a connect is waiting on, to hear its failure.
    property var watched: null
    property Connections failures: Connections {
        target: provider.watched
        ignoreUnknownSignals: true
        function onConnectionFailed(reason) {
            provider.watched = null
            provider.failed(reason === ConnectionFailReason.NoSecrets ? "credentials" : "driver")
        }
    }

    // a rescan keeps the scanner on briefly, then releases it.
    property Timer scanRelease: Timer {
        interval: 15000
        onTriggered: if (provider.device) provider.device.scannerEnabled = false
    }

    function dispatch(op: string, target: var): void {
        if (op === "setEnabled") {
            Networking.wifiEnabled = target
        } else if (op === "connect") {
            const n = networkNamed(target)
            if (!n) { failed("disappeared"); return }
            watched = n
            n.connect()
        } else if (op === "rescan") {
            if (!device) { failed("disappeared"); return }
            device.scannerEnabled = true
            scanRelease.restart()
        }
    }
}
