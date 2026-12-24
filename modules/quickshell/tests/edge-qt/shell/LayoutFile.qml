// the grid the test asks for, at once.
import QtQuick
Item {
    property bool holding: false
    property int revision: 1
    readonly property var layout: ({ slots: [
        { key: "links", size: "2x2", group: "connectivity", ids: ["wifi", "bluetooth"] },
        { key: "output", size: "2x1", id: "sound" },
        { key: "power", size: "2x1", id: "battery" },
        { key: "screen", size: "4x1", id: "display", with: ["night"] },
        { key: "volume", size: "4x1", id: "sound", with: ["mic"] },
        { key: "mic", size: "1x1", id: "mic" }
    ] })
}
