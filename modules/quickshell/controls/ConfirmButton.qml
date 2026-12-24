// ConfirmButton.qml
// a 36px pill for inline confirmations (Sections.qml): Cancel on the well,
// the destructive one in system red.
//
// @prop ink - the card's glass ink
// @prop label - button text
// @prop destructive - system red with white text
// @prop target - what a tap acts on, as text: if it changes during a press,
//   the release does nothing. optional.
// a second finger anywhere in the window ends a destructive press for good: a
// MouseArea sees only its own, and clicks.
// @signal picked - tapped

import QtQuick
import QtQuick.Layouts
import QtQuick.Window
import "../design" as Design
import "../primitives" as Primitives

Item {
    id: cb
    property var ink: Design.Theme.t.glassInk
    property string label: ""
    property bool destructive: false
    property string target: ""
    property string pressTarget: ""
    property bool spoiled: false
    signal picked()
    Layout.fillWidth: true
    Layout.preferredHeight: 36
    Primitives.Press { id: press; pressed: cbArea.pressed && !cb.spoiled; w: cb.width; h: cb.height }
    Accessible.role: Accessible.Button
    Accessible.name: label
    // only the paint swells: the input area stays the button's own bounds.
    Rectangle {
        anchors.fill: parent
        radius: 18
        color: cb.destructive ? (press.pressed ? "#D70015" : "#FF453A") : cbArea.pressed ? cb.ink.pressed : cb.ink.well
        border.width: cb.destructive ? 0 : 1
        border.color: cb.ink.line
        scale: press.scaling
        Primitives.T {
            anchors.centerIn: parent
            ink: cb.ink
            text: cb.label
            size: "body"
            color: cb.destructive ? "#FFFFFF" : cb.ink.fg
        }
    }
    MouseArea {
        id: cbArea
        anchors.fill: parent
        cursorShape: Qt.PointingHandCursor
        onPressed: cb.pressTarget = cb.target
        onClicked: if (cb.target === cb.pressTarget && !cb.spoiled) cb.picked()
    }
    Primitives.Fingers {
        parent: cb.Window.contentItem
        anchors.fill: parent
        showing: cb.destructive && cb.visible
        onLanded: cb.spoiled = fingers > 1
        onReset: cb.spoiled = false
    }
}
