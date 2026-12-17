import QtQuick
import QtQuick.Layouts
import Quickshell.Services.Notifications
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

Item {
    id: root

    required property Notification notification
    required property bool isLast

    property int padding: Design.Theme.t.space4
    readonly property string actionsKey: "actions"
    property var notificationActions: root.notification[root.actionsKey] || []

    signal dismissed()
    signal expired()

    implicitWidth: parent ? parent.width : contentLayout.implicitWidth + padding * 2
    implicitHeight: contentLayout.implicitHeight + padding * 2

    Rectangle {
        anchors.fill: parent
        color: "transparent"
        bottomLeftRadius: Design.Theme.t.radiusMd
        clip: true
    }

    ColumnLayout {
        id: contentLayout
        anchors.fill: parent
        anchors.margins: root.padding
        spacing: Design.Theme.t.space1

        RowLayout {
            Layout.fillWidth: true
            spacing: Design.Theme.t.space2

            Primitives.T {
                text: root.notification.summary || "notification"
                size: "headline"
                tone: "bezel"
                elide: Text.ElideRight
                Layout.fillWidth: true
            }

            Symbols.Symbol {
                id: dismissButton
                implicitWidth: 16
                implicitHeight: 16
                name: "xmark"
                pointSize: 11
                color: dismissMouse.containsMouse ? Design.Theme.t.bezelForeground : Design.Theme.t.bezelMuted

                Behavior on color {
                    ColorAnimation { duration: Design.Theme.t.durationSlow; easing.type: Easing.OutQuint }
                }

                MouseArea {
                    id: dismissMouse
                    anchors.fill: parent
                    anchors.margins: -4
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        root.dismissed()
                        if (root.notification) {
                            root.notification.dismiss()
                        }
                    }
                }
            }
        }

        Primitives.T {
            text: root.notification.body
            tone: "bezelMuted"
            wrapMode: Text.WordWrap
            lineHeight: 1.25
            Layout.fillWidth: true
            visible: text.length > 0
            maximumLineCount: 3
            elide: Text.ElideRight
        }

        Primitives.T {
            text: root.notification.appName
            size: "caption"
            tone: "bezelMuted"
            elide: Text.ElideRight
            Layout.fillWidth: true
            visible: text.length > 0
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: Design.Theme.t.space1
            spacing: Design.Theme.t.space2

            Repeater {
                model: root.notificationActions

                Rectangle {
                    id: actionChip
                    required property NotificationAction modelData

                    implicitWidth: actionText.implicitWidth + Design.Theme.t.space4
                    implicitHeight: Design.Theme.t.rowHeight - Design.Theme.t.space1
                    color: actionMouse.pressed ? Design.Theme.t.bezelPressed : actionMouse.containsMouse ? Design.Theme.t.bezelHover : Qt.rgba(1, 1, 1, 0.06)
                    radius: height / 2

                    Behavior on color {
                        ColorAnimation { duration: Design.Theme.t.durationFast }
                    }

                    Primitives.T {
                        id: actionText
                        anchors.centerIn: parent
                        text: actionChip.modelData.text
                        size: "footnote"
                        tone: "bezel"
                    }

                    MouseArea {
                        id: actionMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: actionChip.modelData.invoke()
                    }
                }
            }
        }
    }

    Timer {
        interval: root.notification.expireTimeout > 0 ? root.notification.expireTimeout : 5000
        running: true
        onTriggered: {
            root.notification.expire()
            root.expired()
        }
    }
}
