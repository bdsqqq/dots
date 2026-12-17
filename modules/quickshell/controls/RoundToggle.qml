// RoundToggle.qml
// a 1×1 radio in the control center's connectivity tile: a circle that fills
// blue while on and swaps its glyph (wifi ↔ wifi.slash), like the iOS grid
// (docs/refs/9-ios-control-center.jpg). the glyph is always light ink: the
// veil and the blue carry contrast, never a polarity flip (docs/MATERIAL.md).
// a pending toggle dims, pulses its glyph and ignores taps until it settles.
//
// @prop checked - on
// @prop pending - a toggle is in flight: no taps, pulsing glyph
// @prop symbol - glyph while on; offSymbol while off (defaults to symbol)
// @prop label - accessible name; not drawn (the status row says it)
// @prop ink - the tile's Frame.ink
// @signal toggled(next)

import QtQuick
import "../design" as Design
import "../symbols" as Symbols

Item {
    id: root

    property bool checked: false
    property bool pending: false
    property string symbol: ""
    property string offSymbol: symbol
    property string label: ""
    property var ink: Design.Theme.t.ink
    // iOS system blue (dark): the one colour on the glass, for "on".
    property color activeFill: "#0A84FF"
    property bool hovered: false
    property bool pressed: false

    signal toggled(bool next)

    implicitWidth: 64
    implicitHeight: 64

    Accessible.role: Accessible.CheckBox
    Accessible.name: label
    Accessible.checkable: true
    Accessible.checked: checked

    Rectangle {
        id: disc
        anchors.centerIn: parent
        width: Math.min(root.width, root.height)
        height: width
        radius: width / 2
        color: root.checked ? root.activeFill : Qt.rgba(1, 1, 1, root.hovered ? 0.18 : 0.12)
        opacity: root.pending ? 0.6 : 1
        scale: root.pressed ? 0.94 : 1
        border.width: root.checked ? 0 : 1
        border.color: root.ink.line

        Behavior on color { ColorAnimation { duration: Design.Theme.t.durationMed } }
        Behavior on scale { NumberAnimation { duration: Design.Theme.t.durationFast; easing.type: Easing.OutQuad } }
        Behavior on opacity { NumberAnimation { duration: Design.Theme.t.durationMed } }

        Symbols.Symbol {
            id: glyph
            anchors.centerIn: parent
            width: 28
            height: 28
            name: root.checked ? root.symbol : root.offSymbol
            pointSize: 20
            color: root.ink.fg

            SequentialAnimation on opacity {
                running: root.pending
                loops: Animation.Infinite
                alwaysRunToEnd: true
                NumberAnimation { to: 0.35; duration: 420; easing.type: Easing.InOutQuad }
                NumberAnimation { to: 1; duration: 420; easing.type: Easing.InOutQuad }
            }
        }
    }

    MouseArea {
        anchors.fill: parent
        enabled: !root.pending
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onEntered: root.hovered = true
        onExited: root.hovered = false
        onPressed: root.pressed = true
        onReleased: root.pressed = false
        onCanceled: root.pressed = false
        onClicked: root.toggled(!root.checked)
    }
}
