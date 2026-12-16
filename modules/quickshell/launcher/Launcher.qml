// Launcher.qml
// touch-first app launcher: search field + flickable list of desktop entries.
// why: vicinae's list can't be scrolled by touch on the handheld. this reuses
//      the shell's own surface/tokens so it looks like the control center.
//
// lives on the overlay layer so it opens above fullscreen games; niri covers
// the top layer with focused fullscreen windows.
//
// @prop isOpen - controlled by the shell; the launcher never opens itself
// @signal closeRequested - escape, backdrop tap, or after launching an app

import QtQuick
import Quickshell
import Quickshell.Wayland
import "../design" as Design
import "../primitives" as Primitives
import "AppSearch.js" as AppSearch

PanelWindow {
    id: root

    required property var screen
    property bool isOpen: false

    signal closeRequested

    // snapshot of DesktopEntries as plain objects, rebuilt when entries change.
    // why: AppSearch.filter is plain js and must not depend on qml object types.
    property var allApps: []
    property string query: ""
    readonly property var visibleApps: AppSearch.filter(allApps, query)
    property int currentIndex: 0

    function rebuildApps(): void {
        const entries = DesktopEntries.applications.values
        const apps = []
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i]
            if (!e || e.noDisplay || !e.name) continue
            apps.push({ id: e.id, name: e.name, genericName: e.genericName, keywords: e.keywords, icon: e.icon })
        }
        allApps = apps
    }

    function launch(app): void {
        const entry = DesktopEntries.byId(app.id)
        if (!entry) {
            console.warn("launcher: launch failed, entry gone", JSON.stringify({ appId: app.id, outcome: "missing" }))
            return
        }
        entry.execute()
        console.info("launcher: launched", JSON.stringify({ appId: app.id, query: query.length, outcome: "launched" }))
        closeRequested()
    }

    onIsOpenChanged: {
        if (isOpen) {
            query = ""
            currentIndex = 0
            search.forceActiveFocus()
        }
    }
    onQueryChanged: currentIndex = 0

    Component.onCompleted: rebuildApps()
    Connections {
        target: DesktopEntries.applications
        function onValuesChanged(): void { root.rebuildApps() }
    }

    anchors {
        top: true
        bottom: true
        left: true
        right: true
    }
    visible: isOpen
    color: "transparent"
    exclusiveZone: 0

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-launcher"
    // keyboard only while open, so typing goes to the search field.
    WlrLayershell.keyboardFocus: isOpen ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None

    // tapping outside the panel closes it.
    MouseArea {
        anchors.fill: parent
        onClicked: root.closeRequested()
    }

    Primitives.Surface {
        id: panel
        anchors.centerIn: parent
        width: Math.min(root.screen.width - Design.Theme.t.space8 * 2, 560)
        height: Math.min(root.screen.height - Design.Theme.t.space8 * 2, 640)
        radiusToken: "lg"

        // swallow taps on the panel so they don't reach the close backdrop.
        MouseArea { anchors.fill: parent }

        Column {
            anchors.fill: parent
            anchors.margins: Design.Theme.t.space4
            spacing: Design.Theme.t.space3

            Rectangle {
                id: searchBox
                width: parent.width
                height: 48
                radius: Design.Theme.t.radiusRoundedMd
                color: Design.Theme.t.mutedSurface
                border.color: search.activeFocus ? Design.Theme.t.ring : Design.Theme.t.border
                border.width: 1

                TextInput {
                    id: search
                    anchors.fill: parent
                    anchors.leftMargin: Design.Theme.t.space4
                    anchors.rightMargin: Design.Theme.t.space4
                    verticalAlignment: TextInput.AlignVCenter
                    color: Design.Theme.t.foreground
                    font.family: "Berkeley Mono"
                    font.pixelSize: Design.Theme.t.textBase
                    clip: true
                    text: root.query
                    onTextEdited: root.query = text

                    Keys.onEscapePressed: root.closeRequested()
                    Keys.onUpPressed: root.currentIndex = Math.max(0, root.currentIndex - 1)
                    Keys.onDownPressed: root.currentIndex = Math.min(root.visibleApps.length - 1, root.currentIndex + 1)
                    Keys.onReturnPressed: {
                        if (root.visibleApps.length > 0) root.launch(root.visibleApps[root.currentIndex])
                    }
                    Keys.onEnterPressed: {
                        if (root.visibleApps.length > 0) root.launch(root.visibleApps[root.currentIndex])
                    }
                }

                Primitives.T {
                    anchors.left: parent.left
                    anchors.leftMargin: Design.Theme.t.space4
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.query.length === 0
                    tone: "muted"
                    text: "search apps"
                }
            }

            AppList {
                id: list
                width: parent.width
                height: parent.height - searchBox.height - parent.spacing
                apps: root.visibleApps
                currentIndex: root.currentIndex
                onActivated: function(app) { root.launch(app) }
                onCurrentIndexChanged: positionViewAtIndex(currentIndex, ListView.Contain)
            }
        }

        Primitives.T {
            anchors.centerIn: parent
            visible: root.visibleApps.length === 0
            tone: "muted"
            text: root.allApps.length === 0 ? "no apps found" : "no matches"
        }
    }
}
