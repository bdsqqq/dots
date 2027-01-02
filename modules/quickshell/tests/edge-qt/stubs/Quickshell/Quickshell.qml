pragma Singleton
import QtQml
QtObject {
    id: root
    property var launched: []
    // captures land as their window maps (../../shell/GlassBackdrop.qml).
    property bool captures: false
    // niri draws the glass (Wayland/ShellGlass.qml).
    property bool glass: false
    // the running niri blurs behind the bar (Wayland/EdgeBlur.qml).
    property bool blurs: false
    // and blurs what several windows ask for once, with a seam.
    property bool shares: false
    // told of each Process as it starts, so a test can answer for the machine.
    property var run: null
    property var screens: [root.screen]
    readonly property QtObject captureWindow: QtObject { property real devicePixelRatio: 1 }
    readonly property QtObject screen: QtObject { property string name: "eDP-1"; property real width: 1280; property real height: 800; property int orientation: 0; property real devicePixelRatio: 1 }
    property string navigation: ""
    property string edgeStream: ""
    function env(name: string): var {
        if (name === "QS_NAVIGATION") return navigation
        if (name === "QS_EDGE_STREAM") return edgeStream
        if (name === "NIRI_SOCKET" && edgeStream === "1") return "/mock/niri"
        return ""
    }
    readonly property string shellDir: "/mock"
    readonly property int processId: 1
    readonly property date launchTime: new Date()
    signal reloadCompleted()
    signal reloadFailed(string why)
    function shellPath(path: string): string { return path }
    function iconPath(name: string, fallback: string): string { return "" }
    function execDetached(command: var): void { launched = launched.concat([command]) }
}
