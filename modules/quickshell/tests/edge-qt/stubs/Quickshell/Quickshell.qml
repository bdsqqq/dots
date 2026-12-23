pragma Singleton
import QtQml
QtObject {
    id: root
    property var launched: []
    // captures land as their window maps (../../shell/GlassBackdrop.qml).
    property bool captures: false
    property var screens: [root.screen]
    readonly property QtObject screen: QtObject { property string name: "eDP-1"; property real width: 1280; property real height: 800 }
    function env(name: string): var { return "" }
    function shellPath(path: string): string { return path }
    function execDetached(command: var): void { launched = launched.concat([command]) }
}
