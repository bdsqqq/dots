// a plain window with the layer-shell properties the shell sets; ../../run.ts
// turns the attached `WlrLayershell.x` ones into `wlr_x`.
import QtQuick
import QtQuick.Window
Window {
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
    width: anchors.left && anchors.right ? 1280 : implicitWidth
    height: anchors.top && anchors.bottom ? 800 : implicitHeight
    flags: Qt.FramelessWindowHint
}
