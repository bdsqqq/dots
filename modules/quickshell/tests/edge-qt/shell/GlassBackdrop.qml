// a capture that lands when the test says.
import QtQuick
import Quickshell
Item {
    property var screen
    property bool mapped: false
    property bool mipmap: false
    property bool active: true
    property url wallpaper
    property point outputOrigin
    property bool landed: false
    property bool timedOut: false
    property bool live: true
    property bool probed: true
    property Item texture: null
    property real pixelRatio: 1
    readonly property bool revealed: mapped && (landed || Quickshell.captures)
    onMappedChanged: if (!mapped) landed = false
}
