pragma Singleton
import QtQml
QtObject {
    id: root
    property var launched: []
    // captures land as their window maps (../../shell/GlassBackdrop.qml).
    property bool captures: false
    // told of each Process as it starts, so a test can answer for the machine.
    property var run: null
    property var screens: [root.screen]
    readonly property QtObject screen: QtObject { property string name: "eDP-1"; property real width: 1280; property real height: 800 }
    property string navigation: ""
    function env(name: string): var { return name === "QS_NAVIGATION" ? navigation : "" }
    function shellPath(path: string): string { return path }
    function iconPath(name: string, fallback: string): string { return "" }
    function execDetached(command: var): void { launched = launched.concat([command]) }
}
