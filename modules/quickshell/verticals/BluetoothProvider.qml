// BluetoothProvider.qml
// the bluetooth vertical's provider (verticals/bluetooth.ts). it does no
// polling of its own: it reads the public state of a BluetoothModule a
// control center attached (Registry.attach) and calls that module's actions.
// a readback only changes when the state does, so the module's polls don't
// wake the registry.
//
//   readback                 plain data; bluetooth.ts `adopt` turns it into state
//   dispatch(request, op, target)
//   failed(request, reason)  the module isn't there to drive

import QtQuick
import Quickshell

Scope {
    id: provider

    property var source: null
    property var readback: null
    signal failed(string request, string reason)

    function sample(): void {
        const m = source
        let next = null
        if (m) {
            const devices = []
            const model = m.devices
            for (let i = 0; model && i < model.count; i++) {
                const d = model.get(i)
                devices.push({ address: String(d.mac), name: String(d.name), connected: m.connectedDevice === d.mac, battery: null })
            }
            next = { backend: true, powered: !!m.bluetoothOn, scanning: !!m.scanning, devices: devices }
        }
        const text = JSON.stringify(next)
        if (text !== lastText) { lastText = text; readback = next }
    }
    property string lastText: ""
    onSourceChanged: sample()
    Connections {
        target: provider.source
        ignoreUnknownSignals: true
        function onBluetoothOnChanged() { Qt.callLater(provider.sample) }
        function onScanningChanged() { Qt.callLater(provider.sample) }
        function onConnectedDeviceChanged() { Qt.callLater(provider.sample) }
    }
    Connections {
        target: provider.source ? provider.source.devices : null
        ignoreUnknownSignals: true
        function onCountChanged() { Qt.callLater(provider.sample) }
    }

    function dispatch(request: string, op: string, target: var): void {
        const m = source
        if (!m) { failed(request, "disappeared"); return }
        // the module only flips: the vertical already refused a no-op.
        if (op === "setEnabled") { if (!!m.bluetoothOn !== target) m.togglePower() }
        else if (op === "setScanning") { if (!!m.scanning !== target) m.toggleScan() }
        else if (op === "setConnected") {
            if (!target) { failed(request, "disappeared"); return }
            if ((m.connectedDevice === target.address) !== target.connected) m.toggleDevice(target.address)
        }
    }
}
