// BatteryProvider.qml
// the battery vertical's provider (verticals/battery.ts): reads an attached
// BatteryModule's public state and calls its `setProfile`. no polling here.
// the power button's light is PowerLight.qml's.
//
// @prop registry - Registry.qml, for the light; null: no light

import QtQuick
import Quickshell

Scope {
    id: provider

    property var source: null
    property alias registry: light.registry
    PowerLight {
        id: light
        onFailed: (request, reason) => {
            provider.failedWhy = failedWhy
            provider.failed(request, reason)
        }
    }
    readonly property var readback: source ? {
        backend: true,
        percent: source.batteryPercent,
        status: source.batteryStatus,
        watts: source.powerDraw,
        profile: source.currentPowerProfile,
        modeRead: modeRead,
        light: light.readback
    } : null
    signal failed(string request, string reason)
    // what the driver said about the failure it tells of next (Registry.qml report).
    property string failedWhy: ""
    // battery.ts Battery.modeRead.
    property string modeRead: ""
    Connections {
        target: provider.source?.profileSet ? provider.source : null
        function onProfileSet(request, why) {
            if (why === "") { provider.modeRead = request; return }
            provider.failedWhy = why
            provider.failed(request, "driver")
        }
    }

    // holds (Registry.hold): a detail card holds under its screen's key, a
    // shown battery card under "card:" + that key. the read module follows
    // them whichever screen they're on: any hold keeps its percent/status
    // live, a detail hold also samples watts. a new source takes them over.
    property var holds: ({})
    readonly property bool watched: Object.keys(holds).length > 0
    readonly property bool drawWatched: Object.keys(holds).some(k => k.indexOf("card:") !== 0)
    function hold(key: string, on: bool): void {
        if (!!holds[key] === on) return
        const next = Object.assign({}, holds)
        if (on) next[key] = true
        else delete next[key]
        holds = next
    }
    property var driven: null
    function drive(): void {
        if (driven && driven !== source) { driven.watched = false; driven.drawWatched = false }
        driven = source
        if (!source) return
        if (source.watched !== watched) source.watched = watched
        if (source.drawWatched !== drawWatched) source.drawWatched = drawWatched
    }
    onSourceChanged: drive()
    onWatchedChanged: drive()
    onDrawWatchedChanged: { drive(); if (drawWatched) light.look() }

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setPowerLight") { light.set(request, target); return }
        if (!source) { failed(request, "disappeared"); return }
        if (op === "setMode" && !source.setProfile(request, target)) failed(request, "driver")
    }
}
