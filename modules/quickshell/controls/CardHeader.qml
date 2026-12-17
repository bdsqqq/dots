// CardHeader.qml
// the first row of every control center card: symbol, title, optional detail,
// then trailing controls (a switch, a value). one component so every card
// shares the same height, icon column, title style and left edge.
//
// @prop symbol - SF Symbol name
// @prop symbolValue - variable value for the symbol (volume bars), -1 for none
// @prop title - headline text ("wi-fi")
// @prop detail - footnote after the title, muted ("Bike", "charging")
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
    property string title: ""
    property string detail: ""

    Layout.fillWidth: true
    Layout.preferredHeight: Design.Theme.t.rowHeight
    spacing: Design.Theme.t.space2

    Symbols.Symbol {
        Layout.preferredWidth: Design.Theme.t.iconColumn
        Layout.preferredHeight: Design.Theme.t.iconColumn
        Layout.alignment: Qt.AlignVCenter
        name: root.symbol
        value: root.symbolValue
        pointSize: 14
        color: Design.Theme.t.foreground
    }

    Primitives.T {
        text: root.title
        size: "headline"
        Layout.alignment: Qt.AlignVCenter
    }

    Primitives.T {
        text: root.detail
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
