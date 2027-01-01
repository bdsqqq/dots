import QtQml
import Quickshell

// niri's side is only whether it is there (Quickshell.blurs).
QtObject {
    readonly property bool supported: Quickshell.blurs
    readonly property bool partsSupported: Quickshell.parts
    property int part
    property real partWidth
    property real partTop
    property real partFade
    property var window
    property bool enabled: true
    property real topBand
    property real topBlur
    property real rightBand
    property real rightProgress
    property real rightBlur
}
