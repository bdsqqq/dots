// ResultList.qml
// presentation only: renders the rows it is given and reports activation.
// why: what a row is and what it does lives in results.ts; this list has no
//      opinion on apps vs commands and can show any supplied rows.
//
// @prop rows - array of results.ts Result { key, title, subtitle, icon, action }
//   icon is { kind: "app", name } or { kind: "symbol", name } (an SF Symbol)
// @prop currentIndex - keyboard-highlighted row
// @prop outer - metrics of the frame the list sits in; row highlights nest in
//   it (flush with its content edge, so a 24 / 8 panel gives them 16)
// @prop ink - colours for labels, symbols and highlights (the panel's)
// @signal activated(row) - a row was tapped/clicked or chosen with enter

import QtQuick
import Quickshell
import Quickshell.Widgets
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

ListView {
    id: root

    property var rows: []
    property var outer: null
    property var ink: Design.Theme.t.ink
    // 44 is apple's minimum touch target; smaller rows are hard to tap on the handheld.
    readonly property int rowHeight: 44

    signal activated(var row)

    model: rows
    clip: true
    spacing: 2
    // flick is the touch path: the reason this launcher exists.
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.VerticalFlick
    keyNavigationEnabled: false
    highlightMoveDuration: 0
    // the host scrolls the selection into view (Launcher.qml, edge.reveal),
    // keeping it clear of the blurred band under the search row.
    highlightFollowsCurrentItem: false

    delegate: Item {
        id: item

        required property var modelData
        required property int index
        // "enter" rows open a step; a chevron says so before tapping.
        readonly property bool opensStep: modelData.action.kind === "enter"

        width: root.width
        height: root.rowHeight

        Primitives.Frame {
            anchors.fill: parent
            role: "field"
            outer: root.outer
            material: "highlight"
            fill: tap.pressed ? root.ink.pressed
                : (item.index === root.currentIndex || tap.containsMouse) ? root.ink.hover
                : "transparent"
        }

        // apps keep their own themed icon; shell actions draw an SF Symbol in
        // the text colour, so they follow light/dark mode.
        Item {
            id: icon
            anchors.left: parent.left
            anchors.leftMargin: Design.Theme.t.space2
            anchors.verticalCenter: parent.verticalCenter
            width: 24
            height: 24

            IconImage {
                anchors.fill: parent
                visible: item.modelData.icon.kind === "app"
                source: visible ? Quickshell.iconPath(item.modelData.icon.name, "application-x-executable") : ""
            }

            Symbols.Symbol {
                anchors.fill: parent
                visible: item.modelData.icon.kind === "symbol"
                name: visible ? item.modelData.icon.name : ""
                pointSize: 15
                color: root.ink.fg
            }
        }

        Column {
            anchors.left: icon.right
            anchors.leftMargin: Design.Theme.t.space2
            anchors.right: chevron.left
            anchors.rightMargin: Design.Theme.t.space2
            anchors.verticalCenter: parent.verticalCenter
            spacing: 0

            Primitives.T {
                width: parent.width
                text: item.modelData.title
                ink: root.ink
                // a device's own name can carry line breaks.
                maximumLineCount: 1
                wrapMode: Text.NoWrap
                elide: Text.ElideRight
            }

            Primitives.T {
                width: parent.width
                visible: item.modelData.subtitle.length > 0
                text: item.modelData.subtitle
                ink: root.ink
                tone: "muted"
                size: "bodySm"
                elide: Text.ElideRight
            }
        }

        Symbols.Symbol {
            id: chevron
            anchors.right: parent.right
            anchors.rightMargin: Design.Theme.t.space2
            anchors.verticalCenter: parent.verticalCenter
            width: item.opensStep ? 12 : 0
            height: 16
            visible: item.opensStep
            name: "chevron.right"
            pointSize: 11
            color: root.ink.muted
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
