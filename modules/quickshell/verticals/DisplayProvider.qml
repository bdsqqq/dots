// DisplayProvider.qml
// the display vertical's provider (verticals/display.ts): reads an attached
// BrightnessModule's `brightness` (it polls) and writes with brightnessctl.
// the percent is a parsed, bounded integer: nothing a caller typed reaches
// the command line as text.

import QtQuick
import Quickshell
import Quickshell.Io

Scope {
    id: provider

    property var source: null
    readonly property var readback: source ? { backend: true, percent: Math.round(source.brightness * 100) } : null
    signal failed(string request, string reason)

    property string active: ""
    Process {
        id: setter
        property int percent: 50
        command: ["brightnessctl", "set", percent + "%"]
        onExited: function(code) {
            if (code !== 0 && provider.active !== "") provider.failed(provider.active, "driver")
            provider.active = ""
        }
    }

    function dispatch(request: string, op: string, target: var): void {
        if (op !== "setBrightness") return
        active = request
        setter.percent = Math.max(3, Math.min(100, Math.round(target)))
        setter.running = true
    }
}
