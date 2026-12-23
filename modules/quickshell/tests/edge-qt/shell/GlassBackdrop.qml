// a capture that lands when the test says.
import QtQuick
Item {
    property var screen
    property bool mapped: false
    property bool mipmap: false
    property bool landed: false
    property bool timedOut: false
    property Item texture: null
    property real pixelRatio: 1
    readonly property bool revealed: mapped && landed
    onMappedChanged: if (!mapped) landed = false
}
