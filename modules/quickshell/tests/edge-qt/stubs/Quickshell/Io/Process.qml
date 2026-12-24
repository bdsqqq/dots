import QtQml
import Quickshell
QtObject {
    property var command
    property bool running
    property QtObject stdout
    // a test that plays the machine is told of every start.
    onRunningChanged: if (running && Quickshell.run) Quickshell.run(this)
    signal exited(int code, int status)
}
