// MenuItem.qml
// Fluid Functionalism menu/list row port.
// why: selectable rows are not mini-cards. upstream uses a lightweight row with
//      body text, a hover preview that bleeds past the card's text edge, and an
//      emphasized label for the current row.
//
// @prop label - primary row text
// @prop detail - optional trailing/status text
// @prop checked - selected/current row state
// @prop symbol - optional trailing SF Symbol, e.g. "wifi"
// @prop symbolValue - 0..1 variable value for that symbol (signal strength)
// @signal selected - emitted when activated

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

Item {
    id: root

    property string label: ""
    property string detail: ""
    property bool checked: false
    property string symbol: ""
    property real symbolValue: -1
    property bool hovered: false

    signal selected

    implicitHeight: Design.Theme.t.rowHeight

    // the background bleeds rowBleed past the text, so the label lines up with
    // the card's other text while the highlight still has room to breathe.
    Rectangle {
        anchors.fill: parent
        anchors.leftMargin: -Design.Theme.t.rowBleed
        anchors.rightMargin: -Design.Theme.t.rowBleed
        radius: Design.Theme.t.radiusInner
        color: root.checked ? Design.Theme.t.activeOverlay : (root.hovered ? Design.Theme.t.hover : "transparent")

        Behavior on color {
            ColorAnimation { duration: Design.Theme.t.durationFast }
        }
    }

    RowLayout {
        anchors.fill: parent
        spacing: Design.Theme.t.space2

        Primitives.T {
            text: root.label
            size: root.checked ? "headline" : "body"
            elide: Text.ElideRight
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
        }

        Primitives.T {
            text: root.detail
            visible: root.detail.length > 0
            size: "footnote"
            tone: "muted"
            elide: Text.ElideRight
            horizontalAlignment: Text.AlignRight
            Layout.maximumWidth: Math.max(48, root.width * 0.35)
            Layout.alignment: Qt.AlignVCenter
        }

        Symbols.Symbol {
            visible: root.symbol.length > 0
            name: root.symbol
            value: root.symbolValue
            pointSize: 13
            color: Design.Theme.t.foreground
            Layout.preferredWidth: Design.Theme.t.iconColumn
            Layout.preferredHeight: Design.Theme.t.iconColumn
            Layout.alignment: Qt.AlignVCenter
        }
    }

    MouseArea {
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor

        onEntered: root.hovered = true
        onExited: root.hovered = false
        onClicked: root.selected()
    }
}
