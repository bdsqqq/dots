// DisplayProvider.qml
// the display vertical's provider (verticals/display.ts): reads an attached
// BrightnessModule's sysfs level (`readPercent`, inotify-driven) and writes
// with brightnessctl. it is the control center's only brightness writer. the
// readback is the real read, never the slider's optimistic `brightness`.
// the percent is a parsed, bounded integer: nothing a caller typed reaches
// the command line as text.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback: null (loading: no module, not probed, or not read yet)
//           | { backend: false }                 no backlight
//           | { backend: true, percent: int }    last sysfs read, 0..100
//   dispatch(request, "setBrightness", percent: int 3..100)
//   failed(request, reason)                       "driver" (brightnessctl exit ≠ 0)

import QtQuick
import Quickshell
import Quickshell.Io

Scope {
    id: provider

    property var source: null
    readonly property var readback: {
        const m = source
        if (!m || !m.probed) return null
        if (!m.hasBacklight) return { backend: false }
        return m.readPercent >= 0 ? { backend: true, percent: m.readPercent } : null
    }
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
        if (!source) { failed(request, "disappeared"); return }
        active = request
        setter.percent = Math.max(3, Math.min(100, Math.round(target)))
        setter.running = true
    }
}
