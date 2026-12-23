// DndProvider.qml
// the dnd vertical's provider (dnd.ts): the switch is the registry's saved
// state itself, so what a restart brings back is what the popups are gated by
// (shell.qml, NotificationPopups.qml `quiet`). no process, timer or bus.
//
// `readback` stays null until the saved state has been read: an arrival
// before that is held, not popped.
//
// @prop registry - Registry.qml: `saved` / `save`

import QtQuick
import Quickshell

Scope {
    id: provider

    property var registry: null
    readonly property bool known: !!registry && registry.savedReady
    readonly property bool on: known && registry.saved("dnd").on === true
    readonly property var readback: known ? { on: on } : null
    signal failed(string request, string reason)

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setEnabled" && registry) registry.save("dnd", { on: target === true })
        else failed(request, "driver")
    }
}
