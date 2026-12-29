// LoginSessions.qml
// which session signing in starts: its name, and a menu under it to pick
// another. nothing shows while there is only one.
//
// it covers the screen, so a tap beside the open menu only closes it. picking
// goes to the controller and touches nothing of the authentication.
//
// QtQuick only, like LoginScreen.qml.
//
// @prop controller - GreetdController
// @prop model - GreetdState
// @prop unit - LoginScreen's
// @prop open - the menu is up

pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Shapes

Item {
    id: root

    required property var controller
    required property var model
    required property real unit
    property color ink: "#F5F5F5"
    property color muted: "#B8B8B8"
    property string fontFamily: "SF Pro"
    property bool open: false

    readonly property bool offered: controller.sessionsReady && model.sessionPaths.length > 1
    /** the session is starting. */
    readonly property bool locked: model.unlocking
    // as of opening: discovery's order changes from boot to boot, and a late
    // session must not move rows under a finger.
    property var order: []

    function toggle(): void {
        if (locked || !offered) return;
        if (!open) order = model.sessionList.map((name, i) => i).sort((a, b) => model.sessionList[a].localeCompare(model.sessionList[b]));
        open = !open;
    }

    function pick(index: int): void {
        if (!open) return;
        controller.selectSessionByIndex(index);
        open = false;
    }

    onLockedChanged: if (locked) open = false

    visible: opacity > 0
    opacity: offered ? 1 : 0
    Behavior on opacity { NumberAnimation { duration: 140 } }

    component Mark: Shape {
        id: mark
        property string path
        property color color: root.ink
        width: 24
        height: 24
        preferredRendererType: Shape.CurveRenderer
        ShapePath {
            strokeColor: mark.color
            strokeWidth: 2
            fillColor: "transparent"
            capStyle: ShapePath.RoundCap
            joinStyle: ShapePath.RoundJoin
            PathSvg { path: mark.path }
        }
    }

    component Name: Text {
        anchors.verticalCenter: parent.verticalCenter
        font.family: root.fontFamily
        font.pixelSize: 17 * root.unit
        textFormat: Text.PlainText
        elide: Text.ElideRight
    }

    MouseArea {
        anchors.fill: parent
        enabled: root.open
        onClicked: root.open = false
    }

    Item {
        id: button
        objectName: "sessionButton"

        // in line with the split keyboard's edge.
        anchors { top: parent.top; right: parent.right; topMargin: 16 * root.unit; rightMargin: 22 * root.unit }
        width: name.width + 64 * root.unit
        height: 52 * root.unit

        Name {
            id: name
            objectName: "sessionName"
            anchors { right: parent.right; rightMargin: 48 * root.unit }
            width: Math.min(implicitWidth, 300 * root.unit)
            text: root.controller.currentSessionName
            color: press.pressed || root.open ? root.ink : root.muted
        }

        Mark {
            anchors { verticalCenter: parent.verticalCenter; horizontalCenter: parent.right; horizontalCenterOffset: -30 * root.unit }
            scale: 0.75 * root.unit
            path: "M6 9.5 L12 15.5 L18 9.5"
            color: name.color
            rotation: root.open ? 180 : 0
            opacity: root.locked ? 0 : 1
            Behavior on rotation { NumberAnimation { duration: 140; easing.type: Easing.OutCubic } }
        }

        MouseArea {
            id: press
            anchors.fill: parent
            enabled: root.offered && !root.locked
            onClicked: root.toggle()
        }

        Accessible.role: Accessible.ButtonMenu
        Accessible.name: "Session: " + name.text
        Accessible.onPressAction: root.toggle()
    }

    // the keyboard's tray.
    Rectangle {
        objectName: "sessionMenu"

        anchors { top: button.bottom; right: button.right; topMargin: 4 * root.unit }
        width: 272 * root.unit
        height: rows.height + 12 * root.unit
        radius: 22 * root.unit
        color: "#141414"
        border.color: "#333333"
        enabled: root.open
        opacity: root.open ? 1 : 0
        visible: opacity > 0
        scale: root.open ? 1 : 0.96
        transformOrigin: Item.TopRight
        Behavior on opacity { NumberAnimation { duration: 140 } }
        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutCubic } }

        // between and around the rows.
        MouseArea { anchors.fill: parent }

        Column {
            id: rows
            anchors { left: parent.left; right: parent.right; top: parent.top; margins: 6 * root.unit }

            Repeater {
                model: root.order

                Rectangle {
                    id: row

                    required property int modelData
                    readonly property bool current: root.model.currentSessionIndex === modelData

                    objectName: "session-" + label.text
                    width: rows.width
                    height: 52 * root.unit
                    radius: 16 * root.unit
                    color: Qt.rgba(1, 1, 1, tap.pressed ? 0.14 : 0)

                    Name {
                        id: label
                        anchors { left: parent.left; right: parent.right; leftMargin: 14 * root.unit; rightMargin: 44 * root.unit }
                        text: root.model.sessionList[row.modelData] || ""
                        color: root.ink
                    }

                    Mark {
                        anchors { verticalCenter: parent.verticalCenter; horizontalCenter: parent.right; horizontalCenterOffset: -24 * root.unit }
                        scale: 0.85 * root.unit
                        path: "M5 12.5 L10 17.5 L19 7"
                        visible: row.current
                    }

                    MouseArea {
                        id: tap
                        anchors.fill: parent
                        onClicked: root.pick(row.modelData)
                    }

                    Accessible.role: Accessible.RadioButton
                    Accessible.name: label.text
                    Accessible.checked: current
                    Accessible.onPressAction: root.pick(modelData)
                }
            }
        }
    }
}
