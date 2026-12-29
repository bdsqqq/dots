import QtQuick
import Quickshell

// reads nothing until the test says what is in it.
Item {
    id: root

    property string path
    property bool blockLoading
    property bool blockWrites
    property bool atomicWrites
    property bool watchChanges
    property bool printErrors
    property string content: ""

    signal loaded
    signal loadFailed

    function text(): string { return content; }
    function setText(t: string): void { content = t; }
    function answer(t: string): void {
        content = t;
        loaded();
    }

    Component.onCompleted: Quickshell.files = Quickshell.files.concat([root])
    Component.onDestruction: Quickshell.files = Quickshell.files.filter(f => f !== root)
}
