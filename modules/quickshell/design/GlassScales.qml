import QtQuick
import Quickshell

// A hint for the next window, not a scale for painting. Tie it to the
// output object: a replug can reuse the name, even at the same resolution.
Instantiator {
    model: Quickshell.screens
    delegate: OutputScale {}
    component OutputScale: QtObject {
        required property var modelData
        property real ratio: 0
        readonly property var geometry: [modelData.width, modelData.height, modelData.orientation, modelData.devicePixelRatio]
        onGeometryChanged: ratio = 0
    }

    function forScreen(screen: var): var {
        for (let i = 0; i < count; ++i) {
            const entry = objectAt(i) as OutputScale
            if (entry?.modelData === screen) return entry
        }
        return null
    }

    function clear(): void {
        for (let i = 0; i < count; ++i) (objectAt(i) as OutputScale).ratio = 0
    }
}
