// ResultList.qml
// presentation only: renders the rows it is given and reports activation.
// why: what a row is and what it does lives in results.ts; this list has no
//      opinion on apps vs commands and can show any supplied rows.
//
// @prop rows - array of results.ts Result { key, title, subtitle, icon, action }
//   icon is { kind: "app", name } or { kind: "symbol", glyph }
// @prop currentIndex - keyboard-highlighted row
// @signal activated(row) - a row was tapped/clicked or chosen with enter

import QtQuick
import Quickshell
import Quickshell.Widgets
import "../design" as Design
import "../primitives" as Primitives

ListView {
    id: root

    property var rows: []
    readonly property int rowHeight: 56

    signal activated(var row)

    model: rows
    clip: true
    spacing: 2
    // flick is the touch path: the reason this launcher exists.
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.VerticalFlick
    keyNavigationEnabled: false
    highlightMoveDuration: 0

    delegate: Item {
        id: item

        required property var modelData
        required property int index
        // "enter" rows open a step; a chevron says so before tapping.
        readonly property bool opensStep: modelData.action.kind === "enter"

        width: root.width
        height: root.rowHeight

        Rectangle {
            anchors.fill: parent
            radius: Design.Theme.t.radiusRoundedMd
            color: tap.pressed ? Design.Theme.t.activeOverlay
                : (item.index === root.currentIndex || tap.containsMouse) ? Design.Theme.t.hover
                : "transparent"

            Behavior on color {
                ColorAnimation { duration: Design.Theme.t.durationFast }
            }
        }

        // apps keep their own themed icon; shell actions draw an SF Symbol as one
        // SF Pro character in the text colour, so they follow light/dark mode.
        Item {
            id: icon
            anchors.left: parent.left
            anchors.leftMargin: Design.Theme.t.space3
            anchors.verticalCenter: parent.verticalCenter
            width: 32
            height: 32

            IconImage {
                anchors.fill: parent
                visible: item.modelData.icon.kind === "app"
                source: visible ? Quickshell.iconPath(item.modelData.icon.name, "application-x-executable") : ""
            }

            Text {
                anchors.centerIn: parent
                visible: item.modelData.icon.kind === "symbol"
                text: visible ? item.modelData.icon.glyph : ""
                font.family: "SF Pro"
                font.pixelSize: 22
                color: Design.Theme.t.foreground
            }
        }

        Column {
            anchors.left: icon.right
            anchors.leftMargin: Design.Theme.t.space3
            anchors.right: chevron.left
            anchors.rightMargin: Design.Theme.t.space2
            anchors.verticalCenter: parent.verticalCenter
            spacing: 2

            Primitives.T {
                width: parent.width
                text: item.modelData.title
                elide: Text.ElideRight
            }

            Primitives.T {
                width: parent.width
                visible: item.modelData.subtitle.length > 0
                text: item.modelData.subtitle
                tone: "muted"
                size: "bodySm"
                elide: Text.ElideRight
            }
        }

        Primitives.T {
            id: chevron
            anchors.right: parent.right
            anchors.rightMargin: Design.Theme.t.space3
            anchors.verticalCenter: parent.verticalCenter
            text: item.opensStep ? "›" : ""
            tone: "muted"
        }

        MouseArea {
            id: tap
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.activated(item.modelData)
        }
    }
}
