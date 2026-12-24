// CardHeader.qml
// the first row of every control center card: symbol, title, optional detail,
// then trailing controls (a switch, a value). one component so every card
// shares the same height, icon column, title style and left edge.
//
// @prop symbol - SF Symbol name
// @prop symbolValue - variable value for the symbol (volume bars), -1 for none
// @prop known - symbol and symbolValue are read, not stand-ins (primitives/Settled.qml)
// @prop title - headline text ("wi-fi")
// @prop detail - footnote after the title, muted ("Bike", "charging")
// @prop rowHeight - the row's height; 44 where it's a touch target
// @prop ink - colours for symbol and labels (the card's Frame.ink); trailing
//   children take it from the caller
// default children go on the trailing end

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

RowLayout {
    id: root

    default property alias trailing: trailingRow.data

    property string symbol: ""
    property real symbolValue: -1
    property bool known: true
    property string title: ""
    property string detail: ""
    property var ink: Design.Theme.t.ink
    property int rowHeight: Design.Theme.t.rowHeight

    Layout.fillWidth: true
    Layout.preferredHeight: rowHeight
    spacing: Design.Theme.t.space2

    Symbols.Symbol {
        Layout.preferredWidth: Design.Theme.t.iconColumn
        Layout.preferredHeight: Design.Theme.t.iconColumn
        Layout.alignment: Qt.AlignVCenter
        name: root.symbol
        value: root.symbolValue
        known: root.known
        pointSize: 14
        color: root.ink.fg
    }

    Primitives.T {
        text: root.title
        ink: root.ink
        size: "headline"
        Layout.alignment: Qt.AlignVCenter
    }

    Primitives.T {
        text: root.detail
        ink: root.ink
        size: "footnote"
        tone: "muted"
        visible: text.length > 0
        elide: Text.ElideRight
        Layout.fillWidth: true
        Layout.alignment: Qt.AlignVCenter
    }

    Item {
        visible: root.detail.length === 0
        Layout.fillWidth: true
    }

    RowLayout {
        id: trailingRow
        spacing: Design.Theme.t.space2
        Layout.alignment: Qt.AlignVCenter
    }
}
