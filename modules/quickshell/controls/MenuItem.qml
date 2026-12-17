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
    // the set for the part of a vibrant glass face under this control
    // (Frame.inkAt); content inside narrows it again.
    readonly property var localInk: ink && ink.frame ? ink.frame.inkAt(root) : ink

    signal selected

    implicitHeight: Design.Theme.t.rowHeight

    // the background bleeds rowBleed past the text, so the label lines up with
    // the card's other text while the highlight still has room to breathe.
    Primitives.Frame {
        anchors.fill: parent
        anchors.leftMargin: margin
        anchors.rightMargin: margin
        role: "field"
        outer: root.outer
        margin: -Design.Theme.t.rowBleed
        material: "highlight"
        fill: root.checked ? root.localInk.pressed : (root.hovered ? root.localInk.hover : "transparent")
    }

    RowLayout {
        anchors.fill: parent
        spacing: Design.Theme.t.space2

        Primitives.T {
            text: root.label
            ink: root.localInk
            size: root.checked ? "headline" : "body"
            elide: Text.ElideRight
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
        }

        Primitives.T {
            text: root.detail
            visible: root.detail.length > 0
            ink: root.localInk
            size: "footnote"
            tone: "muted"
            elide: Text.ElideRight
            horizontalAlignment: Text.AlignRight
            Layout.maximumWidth: Math.max(48, root.width * 0.35)
            Layout.alignment: Qt.AlignVCenter
        }

        Symbols.Symbol {
            id: symbolGlyph
            visible: root.symbol.length > 0
            name: root.symbol
            value: root.symbolValue
            pointSize: 13
            color: (root.localInk.frame ? root.localInk.frame.inkAt(symbolGlyph) : root.localInk).fg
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
