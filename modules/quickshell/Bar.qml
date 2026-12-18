import Quickshell
import Quickshell.Io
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
    // a fullscreen window on this bar's output, not just the focused one.
    property bool isFullscreen: niriState ? niriState.fullscreenOn(screen) : false
    property bool controlCenterOpen: false
    property bool barVisible: false
    // a panel hanging from the bar's bottom right (the notification stack):
    // its width at the seam, arcs included, or 0. the bar stays black through
    // it, tapers back to its fade over one bar height and drops its bottom
    // rim there (docs/MATERIAL.md, bezel bleed).
    property real hangingSpan: 0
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

    // liquid glass over the live output (niri hides the bar from capture),
    // so windows passing under it show through. the wallpaper stands in when
    // no capture lands, and always with liveBackdrop off (a frozen capture of
    // an always-mapped bar would keep whatever was on screen at login). keep
    // the path in step with ../niri/home.nix (swaybg -m fill).
    Primitives.GlassBackdrop {
        id: wallpaper
        screen: bar.screen
        mapped: bar.visible
        // over a fullscreen game the bar keeps its last frame rather than
        // capturing each game frame.
        active: !bar.isFullscreen
        wallpaper: "file:///etc/wallpaper.jpg"
    }

    // one square shape grown past the top and sides by the spill (overscan),
    // so only its bottom edge, bevel and rim fall inside the window: the top
    // and flush ends are attached to the bezel, the bottom is the only
    // exposed side. bezel bleed (../docs/MATERIAL.md): opaque bezel black at
    // the top edge and both flush ends, the same #000 as ScreenCorners,
    // opening by t^2.5 over one bar height from each, the smaller t winning.
    // the clear end is clearVeil's faint grey, like all clear glass: it keeps
    // a visible bottom edge over whatever is behind (docs/refs/4).
    Primitives.LiquidGlass {
        readonly property real spill: Design.Theme.t.liquidGlass.spill
        // the shape, minus spill: overscan above, then the visible strip.
        readonly property real shapeHeight: bar.barHeight + spill
        x: -spill * 2
        y: -spill * 2
        width: bar.width + spill * 4
        height: shapeHeight + spill * 2
        metrics: ({ topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0, padding: 0, border: 0 })
        backdrop: wallpaper.texture
        spec: Design.Theme.t.liquidGlass
        // the bridge is in px from the window's left edge.
        tint: ({
            attached: { left: bar.barHeight, top: bar.barHeight, right: bar.barHeight },
            overscan: spill,
            bridge: bar.hangingSpan > 0 ? { from: bar.width - bar.hangingSpan, to: bar.width + spill, taper: bar.barHeight } : null
        })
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
            color: launcherMouse.pressed ? Design.Theme.t.bezelPressed : launcherMouse.containsMouse ? Design.Theme.t.bezelHover : "transparent"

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
                color: Design.Theme.t.bezelForeground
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
            // light ink over the bar's black glass (../docs/MATERIAL.md): the
            // glass set, whose muted stays readable where the fade opens.
            ink: Design.Theme.t.glassInk
            tone: clockMouse.containsMouse || bar.controlCenterOpen ? "muted" : "fg"
            Layout.alignment: Qt.AlignVCenter

            property date currentTime: new Date()

            text: Qt.formatDateTime(currentTime, "yyyy-MM-dd HH:mm")

            // the label shows minutes: wake once per minute boundary, and only
            // while the bar is mapped (it catches up on show).
            readonly property bool shown: bar.visible
            onShownChanged: {
                if (shown) tick()
                sleepRetry.stop()
                sleepWatch.running = shown
            }
            Component.onCompleted: sleepWatch.running = shown
            function tick() {
                const now = new Date()
                currentTime = now
                minuteTimer.interval = 60000 - (now.getTime() % 60000) + 20
            }

            Timer {
                id: minuteTimer
                interval: 60000
                running: clock.shown
                repeat: true
                onTriggered: clock.tick()
            }

            // Qt timers run on the monotonic clock, which stops during
            // suspend: after resume the minute timer would fire up to a
            // minute late. logind's PrepareForSleep(false) ticks and realigns
            // at once. one continuous busctl subscription while the bar is
            // mapped (blocked, no wakeups) that never rearms, so a freeze
            // between signals can't drop a `false`. busctl block-buffers a
            // pipe; stdbuf makes it flush per signal. a bus without
            // logind retries once a minute; started and stopped imperatively.
            Process {
                id: sleepWatch
                command: ["stdbuf", "-oL", "busctl", "--system", "--limit-messages=infinity", "wait", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "PrepareForSleep"]
                stdout: SplitParser {
                    onRead: function(line) { if (line.trim() === "b false") clock.tick() }
                }
                onExited: if (clock.shown) sleepRetry.restart()
            }
            Timer {
                id: sleepRetry
                interval: 60000
                onTriggered: if (clock.shown) sleepWatch.running = true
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
                    ink: Design.Theme.t.glassInk
                    tone: modelData.id === Hyprland.focusedWorkspace?.id ? "fg" : "muted"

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
