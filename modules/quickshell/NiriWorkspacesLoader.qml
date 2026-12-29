import QtQuick
import "design" as Design
import "primitives" as Primitives
import Quickshell

Item {
    id: root
    
    width: workspacesRow.width
    height: workspacesRow.height

    required property var rows
    readonly property ListModel workspaces: ListModel {}

    onRowsChanged: reconcile()
    Component.onCompleted: reconcile()

    function reconcile() {
        const workspacesData = rows ?? []
        const list = []
        for (const ws of workspacesData) {
            list.push({
                "id": ws.id,
                "idx": ws.idx,
                "name": ws.name || "",
                "output": ws.output || "",
                "isFocused": ws.is_focused === true,
                "isActive": ws.is_active === true
            })
        }
        list.sort((a, b) => {
            if (a.output !== b.output) return a.output.localeCompare(b.output)
            return a.idx - b.idx
        })
        
        // Keep delegates (and an in-flight press) attached to workspace ids.
        for (let i = 0; i < list.length; i++) {
            const row = list[i]
            let j = i
            while (j < workspaces.count && workspaces.get(j).id !== row.id) j++
            if (j === workspaces.count) workspaces.insert(i, row)
            else {
                if (j !== i) workspaces.move(j, i, 1)
                workspaces.set(i, row)
            }
        }
        if (workspaces.count > list.length) workspaces.remove(list.length, workspaces.count - list.length)
    }

    function focusWorkspace(idx) {
        Quickshell.execDetached(["niri", "msg", "action", "focus-workspace", idx.toString()])
    }

    Row {
        id: workspacesRow
        spacing: 0

        Repeater {
            model: workspaces

            Primitives.T {
                required property int idx
                required property bool isFocused

                text: "[" + idx + "]"
                numeric: true
                // the bar's glass ink, not bezelMuted: see Bar.qml's clock.
                ink: Design.Theme.t.glassInk
                tone: isFocused ? "fg" : "muted"

                MouseArea {
                    anchors.fill: parent
                    onClicked: {
                        root.focusWorkspace(idx)
                    }
                }
            }
        }
    }
}
