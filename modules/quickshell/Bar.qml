import Quickshell
import Quickshell.Wayland
import Quickshell.Hyprland
import QtQuick
import "design" as Design
import QtQuick.Layouts

PanelWindow {
    id: bar

    property int barHeight: 45
    property bool hyprlandAvailable: typeof Hyprland !== "undefined"
    property bool isHyprland: hyprlandAvailable && Hyprland.workspaces.count > 0
    property var niriState: null
    property bool isFullscreen: niriState ? niriState.isFullscreen : false
    property bool controlCenterOpen: false
    property bool barVisible: false
    signal controlCenterToggled()

    anchors {
        top: true
        left: true
        right: true
    }

    implicitHeight: barVisible ? barHeight : 0
    visible: barVisible
    color: "#000000"

    // niri covers the top layer with focused fullscreen windows, so the bar
    // lives on overlay to stay reachable over games. over fullscreen it floats
    // instead of reserving space, so the game is not resized.
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-bar"

    exclusiveZone: barVisible && !isFullscreen ? barHeight : 0

    Component.onCompleted: {
        if (niriState) niriState.setScreenSize(screen.width, screen.height)
    }

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: 8
        anchors.rightMargin: 8
        spacing: 0

        Rectangle {
            id: launcherButton
            Layout.preferredWidth: 44
            Layout.fillHeight: true
            radius: 4
            color: launcherMouse.pressed ? "#242424" : launcherMouse.containsMouse ? "#171717" : "transparent"

            function activate() {
                Quickshell.execDetached(["qs", "ipc", "call", "launcher", "toggle"])
            }

            Accessible.role: Accessible.Button
            Accessible.name: "Open application launcher"
            Accessible.onPressAction: launcherButton.activate()

            Text {
                anchors.centerIn: parent
                text: "∗"
                color: "#ffffff"
                font.family: Design.Theme.t.fontSans
                renderType: Text.NativeRendering
                font.pixelSize: 24
            }

            MouseArea {
                id: launcherMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: launcherButton.activate()
            }
        }

        Item { Layout.preferredWidth: 8 }

        Loader {
            id: workspacesLoader
            Layout.alignment: Qt.AlignVCenter
            sourceComponent: bar.isHyprland ? hyprlandWorkspaces : niriWorkspaces
        }

        Item { Layout.fillWidth: true }

        Text {
            id: clock
            color: clockMouse.containsMouse || bar.controlCenterOpen ? "#d1d5db" : "#ffffff"
            font.family: Design.Theme.t.fontNumeric
            renderType: Text.NativeRendering
            font.pixelSize: 24
            Layout.alignment: Qt.AlignVCenter

            property date currentTime: new Date()

            text: Qt.formatDateTime(currentTime, "yyyy-MM-dd HH:mm")

            Behavior on color {
                ColorAnimation { duration: 100; easing.type: Easing.OutQuint }
            }

            Timer {
                interval: 1000
                running: true
                repeat: true
                onTriggered: clock.currentTime = new Date()
            }

            MouseArea {
                id: clockMouse
                anchors.fill: parent
                anchors.margins: -4
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: bar.controlCenterToggled()
            }
        }
    }

    Component {
        id: hyprlandWorkspaces

        Row {
            spacing: 0

            Repeater {
                model: Hyprland.workspaces

                Text {
                    required property HyprlandWorkspace modelData

                    text: "[" + modelData.id + "]"
                    color: modelData.id === Hyprland.focusedWorkspace?.id ? "#d1d5db" : "#6b7280"
                    font.family: Design.Theme.t.fontNumeric
                    renderType: Text.NativeRendering
                    font.pixelSize: 24
                    font.bold: modelData.id === Hyprland.focusedWorkspace?.id

                    MouseArea {
                        anchors.fill: parent
                        onClicked: Hyprland.dispatch("workspace " + modelData.id)
                    }
                }
            }
        }
    }

    Component {
        id: niriWorkspaces

        Row {
            spacing: 0

            NiriWorkspacesLoader {}
        }
    }
}
