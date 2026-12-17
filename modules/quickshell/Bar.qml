import Quickshell
import Quickshell.Wayland
import Quickshell.Hyprland
import QtQuick
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols
import QtQuick.Layouts

PanelWindow {
    id: bar

    property int barHeight: Design.Theme.t.barHeight
    property bool hyprlandAvailable: typeof Hyprland !== "undefined"
    property bool isHyprland: hyprlandAvailable && Hyprland.workspaces.count > 0
    property var niriState: null
    property bool isFullscreen: niriState ? niriState.isFullscreen : false
    property bool controlCenterOpen: false
    property bool barVisible: false
    readonly property var ink: Design.Theme.t.glassInk
    signal controlCenterToggled()

    anchors {
        top: true
        left: true
        right: true
    }

    implicitHeight: barVisible ? barHeight : 0
    visible: barVisible
    color: Design.Theme.t.bezel

    // niri covers the top layer with focused fullscreen windows, so the bar
    // lives on overlay to stay reachable over games. over fullscreen it floats
    // instead of reserving space, so the game is not resized.
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-bar"

    exclusiveZone: barVisible && !isFullscreen ? barHeight : 0

    Component.onCompleted: {
        if (niriState) niriState.setScreenSize(screen.width, screen.height)
    }

    // liquid glass over swaybg's wallpaper, not a capture: the bar stays
    // mapped, and a capture would freeze whatever was on screen at login.
    // windows don't show through it. black (the window's colour) until, or
    // unless, the image loads. keep the path in step with ../niri/home.nix.
    Primitives.GlassBackdrop {
        id: wallpaper
        screen: bar.screen
        mapped: bar.visible
        wallpaper: "file:///etc/wallpaper.jpg"
    }

    // one square shape grown past the top and sides by the spill, so only
    // its bottom edge, bevel and rim fall inside the window.
    Primitives.LiquidGlass {
        readonly property real spill: Design.Theme.t.liquidGlass.spill
        x: -spill * 2
        y: -spill * 2
        width: bar.width + spill * 4
        height: bar.barHeight + spill * 3
        metrics: ({ topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0, padding: 0, border: 0 })
        backdrop: wallpaper.texture
        spec: Design.Theme.t.liquidGlass
    }

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Design.Theme.t.space2
        anchors.rightMargin: Design.Theme.t.space3
        spacing: Design.Theme.t.space2

        Rectangle {
            id: launcherButton
            Layout.preferredWidth: Design.Theme.t.barHeight
            Layout.preferredHeight: Design.Theme.t.barHeight - Design.Theme.t.space1 * 2
            Layout.alignment: Qt.AlignVCenter
            radius: height / 2
            color: launcherMouse.pressed ? bar.ink.pressed : launcherMouse.containsMouse ? bar.ink.hover : "transparent"

            Behavior on color {
                ColorAnimation { duration: Design.Theme.t.durationFast }
            }

            function activate() {
                Quickshell.execDetached(["qs", "ipc", "call", "launcher", "toggle"])
            }

            Accessible.role: Accessible.Button
            Accessible.name: "Open application launcher"
            Accessible.onPressAction: launcherButton.activate()

            Symbols.Symbol {
                anchors.fill: parent
                name: "asterisk"
                pointSize: 13
                color: bar.ink.fg
            }

            MouseArea {
                id: launcherMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: launcherButton.activate()
            }
        }

        Loader {
            id: workspacesLoader
            Layout.alignment: Qt.AlignVCenter
            sourceComponent: bar.isHyprland ? hyprlandWorkspaces : niriWorkspaces
        }

        Item { Layout.fillWidth: true }

        Primitives.T {
            id: clock
            numeric: true
            ink: bar.ink
            tone: clockMouse.containsMouse || bar.controlCenterOpen ? "subtle" : "fg"
            Layout.alignment: Qt.AlignVCenter

            property date currentTime: new Date()

            text: Qt.formatDateTime(currentTime, "yyyy-MM-dd HH:mm")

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

                Primitives.T {
                    required property HyprlandWorkspace modelData

                    text: "[" + modelData.id + "]"
                    numeric: true
                    ink: bar.ink
                    tone: modelData.id === Hyprland.focusedWorkspace?.id ? "fg" : "subtle"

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

            NiriWorkspacesLoader { ink: bar.ink }
        }
    }
}
