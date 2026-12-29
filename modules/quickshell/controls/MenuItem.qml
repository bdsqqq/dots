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
// @prop outer - metrics of the card the row sits in; the highlight nests in it
//   at margin -rowBleed (a 20 / 16 card gives 12)
// @prop ink - colours for label, symbol and highlight (the card's Frame.ink)
// @prop target - what a click acts on, as text: if it changes during a press,
//   the release does nothing. optional.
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
    property var outer: null
    property var ink: Design.Theme.t.ink
    property string target: ""
    property string pressTarget: ""

    signal selected

    implicitHeight: Design.Theme.t.rowHeight

    Primitives.Press { id: press; pressed: area.pressed; w: root.width; h: root.height }

    // the background bleeds rowBleed past the text, so the label lines up with
    // the card's other text while the highlight still has room to breathe.
    Primitives.Frame {
        anchors.fill: parent
        anchors.leftMargin: margin
        anchors.rightMargin: margin
        scale: press.scaling
        role: "field"
        outer: root.outer
        margin: -Design.Theme.t.rowBleed
        material: "highlight"
        fill: root.checked ? root.ink.pressed : (root.hovered ? root.ink.hover : "transparent")
    }

    RowLayout {
        anchors.fill: parent
        scale: press.scaling
        spacing: Design.Theme.t.space2

        Primitives.T {
            text: root.label
            ink: root.ink
            size: root.checked ? "headline" : "body"
            elide: Text.ElideRight
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
        }

        Primitives.T {
            text: root.detail
            visible: root.detail.length > 0
            ink: root.ink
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
            color: root.ink.fg
            // its size from the start: one that waits for the layout to give it
            // builds every layer twice, at 0 and then at this.
            implicitWidth: Design.Theme.t.iconColumn
            implicitHeight: Design.Theme.t.iconColumn
            Layout.preferredWidth: Design.Theme.t.iconColumn
            Layout.preferredHeight: Design.Theme.t.iconColumn
            Layout.alignment: Qt.AlignVCenter
        }
    }

    MouseArea {
        id: area
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor

        onEntered: root.hovered = true
        onExited: root.hovered = false
        onPressed: root.pressTarget = root.target
        onClicked: if (root.target === root.pressTarget) root.selected()
    }
}
