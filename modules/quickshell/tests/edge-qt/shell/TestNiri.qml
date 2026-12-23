// a niri the test answers for.
import QtQml
QtObject {
    property bool ready: true
    property bool fullscreen: false
    property string focusedOutput: "eDP-1"
    function fullscreenOn(screen): bool { return fullscreen }
    function clearOn(screen): bool { return ready && !fullscreen }
}
