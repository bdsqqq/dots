import QtQuick
import QtQuick.Layouts
import Quickshell.Services.Notifications
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

// one notification's content on the stack's glass. the stack paints the
// glass; this draws in `ink`, the set vibrant ink picked for the part of the
// fade it sits on (light over the black top), and stays hidden until
// `inkReady`, so it never shows in the wrong set.
Item {
    id: root

    // a Notification, or a stand-in with the same fields (a test harness).
    required property var notification
    required property bool isLast
    property var ink: Design.Theme.t.glassInk
    property bool inkReady: true
    // the dismiss button sits in the right edge's black fade, darker than the
    // face around the text: the stack picks its ink separately.
    property var dismissInk: ink
    readonly property Item dismissTarget: dismissButton

    property int padding: Design.Theme.t.space4
    readonly property string actionsKey: "actions"
    property var notificationActions: root.notification[root.actionsKey] || []

    signal dismissed()
    signal expired()

    implicitWidth: parent ? parent.width : contentLayout.implicitWidth + padding * 2
    implicitHeight: contentLayout.implicitHeight + padding * 2

    ColumnLayout {
        id: contentLayout
        opacity: root.inkReady ? 1 : 0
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
                color: dismissMouse.containsMouse ? root.dismissInk.fg : root.dismissInk.muted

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
        interval: root.notification.expireTimeout > 0 ? root.notification.expireTimeout : 5000
        running: true
        onTriggered: {
            root.notification.expire()
            root.expired()
        }
    }
}
