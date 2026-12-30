// BluetoothProvider.qml
// the bluetooth vertical's provider (verticals/bluetooth.ts). it does no
// polling of its own: it reads the public state of a BluetoothModule a
// control center attached (Registry.attach) and calls that module's
// absolute actions. the module is event-driven (Quickshell.Bluetooth over
// bluez), so a readback only changes when bluez state does.
//
// - power goes through the module's busctl run (`setPower`), which reads
//   bluez back; a refused or never-matching run fails its request "driver".
// - scanning settles on the adapter's `discovering` (bluez), not on any
//   process exit.
// - connect/disconnect are absolute per device; each row carries its own
//   `connected` and battery.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback: null (loading: no module attached) | {
//     backend: bool,                       false → unavailable (no adapter)
//     powered: bool, scanning: bool,
//     devices: [{ address: string, name: string, connected: bool, battery: int 0..100 | null }]
//   }
//   dispatch(request, op, target)
//     setEnabled   bool
//     setScanning  bool
//     setConnected { address, connected }  absolute, by address
//   settled(request)                       stop tracking that request
//   failed(request, reason)                "disappeared" | "driver"

import QtQuick
import Quickshell

Scope {
    id: provider

    property var source: null
    property var readback: null
    signal failed(string request, string reason)
    // what the driver said about the failure it tells of next (Registry.qml report).
    property string failedWhy: ""

    // the module's power run id → this request's id, while it runs.
    property var powerRequests: ({})

    function sample(): void {
        const m = source
        let next = null
        if (m) {
            if (!m.adapter) next = { backend: false }
            else {
                const devices = []
                const model = m.devices
                for (let i = 0; model && i < model.count; i++) {
                    const d = model.get(i)
                    const b = d.battery === undefined ? -1 : Number(d.battery)
                    devices.push({ address: String(d.mac), name: String(d.name), connected: !!d.connected, battery: b >= 0 ? b : null })
                }
                next = { backend: true, powered: !!m.bluetoothOn, scanning: !!m.scanning, devices: devices }
            }
        }
        const text = JSON.stringify(next)
        if (text !== lastText) { lastText = text; readback = next }
    }
    property string lastText: ""
    onSourceChanged: { powerRequests = ({}); sample() }
    Connections {
        target: provider.source
        ignoreUnknownSignals: true
        function onAdapterChanged() { Qt.callLater(provider.sample) }
        function onBluetoothOnChanged() { Qt.callLater(provider.sample) }
        function onScanningChanged() { Qt.callLater(provider.sample) }
        function onPowerRefused(run) {
            const request = provider.powerRequests[run]
            if (request === undefined) return
            provider.drop(run)
            provider.failedWhy = provider.source.refusedWhy ?? ""
            provider.failed(request, "driver")
        }
    }
    Connections {
        target: provider.source ? provider.source.devices : null
        ignoreUnknownSignals: true
        function onCountChanged() { Qt.callLater(provider.sample) }
        function onDataChanged() { Qt.callLater(provider.sample) }
        function onRowsInserted() { Qt.callLater(provider.sample) }
        function onRowsRemoved() { Qt.callLater(provider.sample) }
        function onModelReset() { Qt.callLater(provider.sample) }
    }

    function drop(run: string): void {
        const next = Object.assign({}, powerRequests)
        delete next[run]
        powerRequests = next
    }

    function dispatch(request: string, op: string, target: var): void {
        const m = source
        if (!m || !m.adapter) { failed(request, "disappeared"); return }
        if (op === "setEnabled") {
            // already shown there (bluez, or a confirmed run whose adapter
            // value still trails): the next readback applies it, so there is one.
            if (!m.togglePending && m.bluetoothOn === !!target) { lastText = ""; Qt.callLater(provider.sample); return }
            const run = m.setPower(!!target)
            // no run: one is already in flight (the module serializes power).
            if (run === "") { failed(request, "driver"); return }
            const next = Object.assign({}, powerRequests)
            next[run] = request
            powerRequests = next
        } else if (op === "setScanning") {
            m.adapter.discovering = !!target
        } else if (op === "setConnected") {
            if (!target || !m.setDeviceConnected(target.address, !!target.connected)) failed(request, "disappeared")
        }
    }

    function settled(request: string): void {
        for (const run in powerRequests) if (powerRequests[run] === request) { drop(run); return }
    }
}
