$ cat /tmp/dots-cards/modules/quickshell/shell.qml

import Quickshell
import Quickshell.Wayland
import Quickshell.Io
import Quickshell.Services.Pipewire
import QtQuick

import "design" as Design
import "overlays" as Overlays
import "launcher" as Launcher
import "verticals" as Verticals
import "primitives/FrameLogic.js" as Logic

ShellRoot {
    id: root

    property alias niriState: _niriState
    property bool barVisible: false
    // who owns the screen (primitives/surfaces.ts): the launcher and the
    // control center are exclusive, latest open wins. a new owner maps only
    // after what it replaces has left, so its capture never photographs that
    // exit; notices move between slots the same way.
    property var surfaces: Logic.initialSurfaces
    readonly property bool controlCenterOpen: surfaces.granted === "controls"
    readonly property bool launcherOpen: surfaces.granted === "launcher"
    // a volume change while surfaces settle back to none; shown after, never
    // once an owner is requested again.
    property bool osdPending: false
    property string launcherQuery: ""
    // the latest `controls detail <id>` request; a navigation, not a write.
    // ControlCenter shows it; superseded by the next request.
    property var controlsDetail: ({ id: "", seq: 0 })

    function occupancy(): var {
        const anyVisible = list => {
            for (let i = 0; i < list.length; i++) if (list[i] && list[i].visible) return true
            return false
        }
        return { noticesMapped: anyVisible(noticeHosts.instances), osdMapped: anyVisible(overlayHosts.instances) }
    }

    function request(which: string, open: bool): void {
        const next = Logic.requestOwner(surfaces, which, open, occupancy())
        if (next.wanted !== "none") {
            // an owner takes the screen: cancel the osd, never replay it.
            volumeOsdDebounce.stop()
            osdPending = false
            hideVolumeOsd()
        }
        surfaces = next
        if (next.settling) settleTimer.restart()

... [319 lines truncated] ...

            reserve: root.osdReserveOn(modelData)
            // the bar reserves its zone, which the stack already keeps below;
            // over fullscreen it floats, so start under its height instead.
            // notices are cards on a plain surface: no bar bridge.
            topInset: root.barVisible && root.niriState.fullscreenOn(modelData) ? Design.Theme.t.barHeight : 0
        }
    }

    // per-screen overlay host for OSDs
    Variants {
        id: overlayHosts
        model: Quickshell.screens

        Overlays.OverlayHost {
            required property var modelData
            screen: modelData
        }
    }

}

[full output: /var/folders/fr/tldwdw292nvf089p7lx5f7100000gn/T/pi-bash-BkrDEI/output.log]