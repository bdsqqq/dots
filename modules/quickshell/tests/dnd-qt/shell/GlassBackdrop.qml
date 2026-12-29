// a capture that lands as soon as the window maps.
import QtQuick
Item {
    property var screen
    property bool mapped: false
    property bool active: true
    property point outputOrigin
    property real glassColumn: 0
    property bool fromLeft: false
    property var copyBounds: null
    property Item texture: null
    property real pixelRatio: 1
    readonly property bool revealed: mapped
}
