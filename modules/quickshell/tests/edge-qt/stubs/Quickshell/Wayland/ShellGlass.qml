import QtQuick
import Quickshell

// niri's side is only whether it is there (Quickshell.glass).
Item {
    readonly property bool supported: Quickshell.glass
    property var values: []
}
