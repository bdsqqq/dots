// a niri the test answers for.
import QtQml
QtObject {
    property var compositor
    property var workspaceRows: []
    property bool ready: true
    property bool monitorsOn: true
    property bool fullscreen: false
    property var focus: ({ workspace: 1, window: 10, overview: false })
    readonly property var navigationState: ready ? focus : null
    property string focusedOutput: "eDP-1"
    function fullscreenOn(screen): bool { return fullscreen }
    function clearOn(screen): bool { return ready && !fullscreen }
}
