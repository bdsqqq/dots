// a plain window with the layer-shell properties the shell sets; ../../run.ts
// turns the attached `WlrLayershell.x` ones into `wlr_x`.
import QtQuick
import QtQuick.Window
Window {
    // not the platform's: the test says how big the output is.
    property var screen: null
    // the one the window really gets: a type that declares its own `screen` leaves this null.
    readonly property var output: screen
    property Edges anchors: Edges {}
    property Edges margins: Edges {}
    property real implicitWidth: 1280
    property real implicitHeight: 800
    property int exclusionMode: 0
    property int exclusiveZone: 0
    property QtObject mask: null
    property int wlr_layer: 0
    property string wlr_namespace: ""
    property int wlr_keyboardFocus: 0
    width: anchors.left && anchors.right ? 1280 - (margins.left || 0) - (margins.right || 0) : implicitWidth
    height: anchors.top && anchors.bottom ? 800 - (margins.top || 0) - (margins.bottom || 0) : implicitHeight
    // mapped unless it says otherwise, as quickshell's.
    visible: true
    flags: Qt.FramelessWindowHint
}
