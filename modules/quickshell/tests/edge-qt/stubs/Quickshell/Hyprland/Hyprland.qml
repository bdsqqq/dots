pragma Singleton
import QtQml
QtObject {
    readonly property var workspaces: ({ count: 0 })
    property QtObject focusedWorkspace: null
}
