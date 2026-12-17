import QtQuick
import QtQuick.Layouts
import Quickshell.Services.Notifications
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

// one notification's content on the stack's glass. the stack paints the
// glass; this draws in glassInk, light over the black top and the clear veil
// alike (docs/MATERIAL.md).
Item {
    id: root

    // a Notification, or a stand-in with the same fields (a test harness).
    required property var notification
    required property bool isLast
    // parked (NotificationPopups.qml): hold expiry; it starts over on resume,
    // so a notice parked behind the launcher still gets its full time.
    property bool paused: false
    property var ink: Design.Theme.t.glassInk

    property int padding: Design.Theme.t.space4
    readonly property string actionsKey: "actions"
    property var notificationActions: root.notification[root.actionsKey] || []

    signal dismissed()
    signal expired()

    implicitWidth: parent ? parent.width : contentLayout.implicitWidth + padding * 2
    implicitHeight: contentLayout.implicitHeight + padding * 2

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
                ink: root.ink
                tone: "fg"
                elide: Text.ElideRight
                Layout.fillWidth: true
            }

            Symbols.Symbol {
                id: dismissButton
                implicitWidth: 16
                implicitHeight: 16
                name: "xmark"
                pointSize: 11
                color: dismissMouse.containsMouse ? root.ink.fg : root.ink.muted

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
            ink: root.ink
            tone: "muted"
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
            ink: root.ink
            tone: "muted"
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
                    required property var modelData

                    implicitWidth: actionText.implicitWidth + Design.Theme.t.space4
                    implicitHeight: Design.Theme.t.rowHeight - Design.Theme.t.space1
                    color: actionMouse.pressed ? root.ink.pressed : actionMouse.containsMouse ? root.ink.hover : root.ink.well
                    radius: height / 2

                    Behavior on color {
                        ColorAnimation { duration: Design.Theme.t.durationFast }
                    }

                    Primitives.T {
                        id: actionText
                        anchors.centerIn: parent
                        text: actionChip.modelData.text
                        size: "footnote"
                        ink: root.ink
                        tone: "fg"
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
        interval: root.notification && root.notification.expireTimeout > 0 ? root.notification.expireTimeout : 5000
        running: !root.paused
        onTriggered: {
            // closed elsewhere already: the wrapper removes itself on closed.
            if (root.notification) root.notification.expire()
            root.expired()
        }
    }
}
