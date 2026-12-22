// RecordProvider.qml
// the record vertical's provider (record.ts): a stub until its slice lands.
// Registry.qml creates it once record.ts is built, never with supplied
// providers, so it may start I/O. `dispatch` runs a checked op; `readback`
// is what record.ts adopts; `failed` names the request it ends.
//
// @prop registry - Registry.qml: other verticals' state and `invoke`

import QtQuick
import Quickshell

Scope {
    id: provider

    property var registry: null
    readonly property var readback: null
    signal failed(string request, string reason)

    function dispatch(request: string, op: string, target: var): void {
        failed(request, "driver")
    }
}
