// ../edge-qt's, with what the popups set besides.
import QtQuick
import QtQuick.Window
Window {
    property Edges anchors: Edges {}
    property Edges margins: Edges {}
    property real implicitWidth: 1280
    property real implicitHeight: 800
    property int exclusiveZone: 0
    property QtObject mask: null
    property int wlr_layer: 0
    property string wlr_namespace: ""
    width: implicitWidth
    height: 800
    flags: Qt.FramelessWindowHint
}
