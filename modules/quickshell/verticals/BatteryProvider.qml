// BatteryProvider.qml
// the battery vertical's provider (verticals/battery.ts): reads an attached
// BatteryModule's public state and calls its `setProfile`. no polling here.

import QtQuick
import Quickshell

Scope {
    id: provider

    property var source: null
    readonly property var readback: source ? {
        backend: true,
        percent: source.batteryPercent,
        status: source.batteryStatus,
        watts: source.powerDraw,
        profile: source.currentPowerProfile
    } : null
    signal failed(string request, string reason)

    function dispatch(request: string, op: string, target: var): void {
        if (!source) { failed(request, "disappeared"); return }
        if (op === "setMode") source.setProfile(target)
    }
}
