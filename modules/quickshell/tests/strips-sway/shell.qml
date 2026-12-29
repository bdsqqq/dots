// one strip per screen, shaped like ../../EdgeStrips.qml, that says what reaches it.
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
ShellRoot {
    id: root
    property bool wide: false
    property bool holed: false
    property bool shown: true
    IpcHandler {
        target: "strip"
        function wide(on: bool): void { root.wide = on }
        function hole(on: bool): void { root.holed = on }
        function show(on: bool): void { root.shown = on }
    }
    Variants {
        model: Quickshell.screens
        PanelWindow {
            id: strip
            required property var modelData
            screen: modelData
            visible: root.shown
            anchors { top: true; bottom: true; right: true }
            margins { top: 8; bottom: 8 }
            implicitWidth: root.wide ? 120 : 8
            exclusionMode: ExclusionMode.Ignore
            color: "transparent"
            WlrLayershell.layer: WlrLayer.Overlay
            Component.onCompleted: if (Quickshell.env("INPUT_ONLY") === "1") strip.inputOnly = true
            mask: Region {
                item: all
                Region { width: strip.width; height: root.holed ? 200 : 0; intersection: Intersection.Subtract }
            }
            Item {
                id: all
                anchors.fill: parent
                PointHandler { onActiveChanged: if (active) console.info("strip down", Math.round(point.scenePosition.x), Math.round(point.scenePosition.y)) }
            }
        }
    }
}
