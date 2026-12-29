import QtQuick
import Quickshell

// lists nothing until the test says what is in it.
Item {
    id: root

    enum Status { Null, Ready, Loading }

    property url folder
    property var nameFilters
    property bool showDirs
    property bool showDotAndDotDot
    property int status: FolderListModel.Null
    property var paths: []
    readonly property int count: paths.length

    function get(index: int, role: string): var { return paths[index]; }
    function answer(found: var): void {
        status = FolderListModel.Loading;
        paths = found;
        status = FolderListModel.Ready;
    }

    Component.onCompleted: Quickshell.folders = Quickshell.folders.concat([root])
    Component.onDestruction: Quickshell.folders = Quickshell.folders.filter(f => f !== root)
}
