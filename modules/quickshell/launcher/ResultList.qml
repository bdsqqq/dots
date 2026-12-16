// AppList.qml
// presentation only: renders the apps it is given and reports activation.
// why: the launcher owns where apps come from (desktop entries) and what
//      launching means; this list can be reused with any supplied array.
//
// @prop apps - array of { id, name, icon } to show, already filtered/ordered
// @prop currentIndex - keyboard-highlighted row
// @signal activated(app) - a row was tapped/clicked or chosen with enter

import QtQuick
import Quickshell
import Quickshell.Widgets
import "../design" as Design
import "../primitives" as Primitives

ListView {
    id: root

    property var apps: []
    readonly property int rowHeight: 56

    signal activated(var app)

    model: apps
    clip: true
    spacing: 2
    // flick is the touch path: the reason this launcher exists.
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.VerticalFlick
    keyNavigationEnabled: false
    highlightMoveDuration: 0

    delegate: Item {
        id: row

        required property var modelData
        required property int index

        width: root.width
        height: root.rowHeight

        Rectangle {
            anchors.fill: parent
            radius: Design.Theme.t.radiusRoundedMd
            color: tap.pressed ? Design.Theme.t.activeOverlay
                : (row.index === root.currentIndex || tap.containsMouse) ? Design.Theme.t.hover
                : "transparent"

            Behavior on color {
                ColorAnimation { duration: Design.Theme.t.durationFast }
            }
        }

        Row {
            anchors.fill: parent
            anchors.leftMargin: Design.Theme.t.space3
            anchors.rightMargin: Design.Theme.t.space3
            spacing: Design.Theme.t.space3

            IconImage {
                anchors.verticalCenter: parent.verticalCenter
                implicitSize: 32
                // empty or unknown icons fall back to the theme's generic app icon.
                source: Quickshell.iconPath(row.modelData.icon, "application-x-executable")
            }

            Primitives.T {
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - 32 - Design.Theme.t.space3
                text: row.modelData.name
                elide: Text.ElideRight
            }
        }

        MouseArea {
            id: tap
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.activated(row.modelData)
        }
    }
}
