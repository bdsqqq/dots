import QtQml
import Quickshell
QtObject {
    property var command
    property bool running
    property QtObject stdout
    property QtObject stderr
    // a test that plays the machine is told of every start.
    onRunningChanged: if (running && Quickshell.run) Quickshell.run(this)
    property bool stdinEnabled
    property var written: []
    function write(s: string): void { written = written.concat([s]) }
    property int killed: 0
    function signal(n: int): void { killed = n }
    signal started()
    signal exited(int code, int status)
}
