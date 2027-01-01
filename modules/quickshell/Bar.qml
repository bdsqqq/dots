import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import Quickshell.Hyprland
import QtQuick
import "design" as Design
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic
import "controls" as Controls
import "verticals/Logic.js" as Verticals
import "symbols" as Symbols
import QtQuick.Layouts

// slides down from the top bezel on one spring (primitives/Slide.qml): the
// content rides it and the blur's band grows with it, their lower edges
// together. opened by a pull from the edge's left quarter (EdgeStrips.qml) or
// `qs ipc call bar`; closed by a drag up on it, or the latter. while it shows it covers the top strips, and takes
// their pulls itself: a pull or drag cancels the press under it, so taps are
// still taps.
PanelWindow {
    id: bar

    property int barHeight: Design.Theme.t.barHeight
    property bool hyprlandAvailable: typeof Hyprland !== "undefined"
    property bool isHyprland: hyprlandAvailable && Hyprland.workspaces.count > 0
    property var niriState: null
    // a fullscreen window on this bar's output, not just the focused one.
    property bool isFullscreen: niriState ? niriState.fullscreenOn(screen) : false
    property bool controlCenterOpen: false
    // the notification center on this output (NotificationCenter.qml): it
    // leaves the strip to the bar, which draws the center's right band there
    // so the two meet without a seam. its band width and 0..1 progress.
    property real centerBand: 0
    property real centerProgress: 0
    // the center draws its band below the strip itself (NotificationCenter.qml
    // seamShown): the veil leaves it to it.
    property bool centerSeam: false
    // the center paints its band (NotificationCenter.qml paints).
    property bool centerPaints: false
    // from where, to the physical px (NotificationCenter.qml paintedTop): or both
    // would darken the row and the column it starts with.
    property real centerPaintedTop: 0
    property real centerPaintedBand: 0
    // what the center leaves to the bar, and how far in the bar's fade is, which
    // the center paints in its band. a veil hides nothing, so under niri's blur
    // each pixel there is one surface's: the strip is the bar's from its first
    // frame until it unmaps, and the center's else. a bar that draws its own
    // capture covers the center, so there it goes by what is asked for.
    readonly property real centerInset: (blurred ? seen.on : barVisible) ? barHeight : 0
    readonly property real centerFade: blurred ? motion.progress : barVisible ? 1 : 0
    Primitives.Settled { id: seen; item: strip; known: bar.blurred }
    // open or asked for, on every output; `pulled`: a finger has this one.
    property bool barVisible: false
    property bool pulled: false
    // the icons beside the clock (verticals/bar.ts barStatus), and whether they
    // are on the output, for what is only read while it shows.
    property var status: Verticals.barStatus({}, Verticals.noLinks)
    signal statusHeld(bool on)
    signal controlCenterToggled()
    signal closeRequested()
    // the pulls that land on it: the bar's own, which it is already open for,
    // the control center's and the launcher's (this output's Slides, or null).
    property var controls: null
    property bool controlsOpened: false
    readonly property alias controlsPull: rightPull
    property var launcher: null
    property bool launcherOpened: false
    property alias previewAllowed: midPull.previewAllowed
    readonly property var pulls: [rightPull, midPull]
    readonly property bool following: leftPull.following || rightPull.following || midPull.following
    readonly property alias contacts: fingers.fingers
    property var leftCorner: null
    property var rightCorner: null
    property var corner: null
    readonly property bool navigating: corner?.navigating ?? false
    function endCorner(released: bool, point: var): void {
        corner?.end(released, point)
        corner = null
    }
    property bool suppressPulls: false
    onSuppressPullsChanged: if (suppressPulls && contacts) cancelPulls()
    function cancelPulls(): void {
        endCorner(false, null)
        leftPull.cancel(false)
        rightPull.cancel(false)
        midPull.cancel(false)
        fingers.untap()
    }
    signal controlsRequested(bool open)
    signal launcherRequested(bool open)
    // its icon was tapped: that's where the launcher opens from.
    signal launcherTapped(var icon)
    signal ended()
    // a tap beside the launcher's button and the clock, which open and close
    // by themselves.
    signal tapped()
    readonly property alias slide: motion
    // it takes input: until then, and once it leaves, the top is the strips'.
    readonly property alias usable: motion.usable
    // what others take of it, and what it takes, as rects on the output (primitives/Cover.qml).
    property var holes: []
    readonly property var claims: usable ? [{ x: 0, y: strip.y, width: width, height: barHeight }] : []
    // a press on it is no tap any more: something else opened meanwhile.
    function untap(): void { fingers.untap() }
    // a finger that pulled down is the pull's until it lifts, back up too.
    onFollowingChanged: if (following) motion.yieldSwipe()
    readonly property alias mapped: motion.mapped
    // a panel of the shell's that comes up to the strip is on this output. one
    // mapped after the bar is drawn over it and fades by itself
    // (primitives/UnderBar.qml); one that was there first is under the pass,
    // whose capture hasn't got it: that lets it through, until it has left.
    property bool crossed: false
    property bool over: false
    onMappedChanged: {
        over = mapped && crossed
        statusHeld(mapped)
    }
    Component.onDestruction: if (mapped) statusHeld(false)
    onCrossedChanged: if (!crossed) over = false
    property real give: over ? 1 : 0
    // it fades what is under it, so that doesn't: the veil alone, over a
    // fullscreen window, or with no backdrop, can't.
    readonly property bool letsThrough: give > 0 && pass.visible
    Behavior on give {
        enabled: motion.position > 0
        NumberAnimation { duration: Design.Theme.t.durationFast }
    }
    Primitives.Slide {
        id: motion
        isOpen: bar.barVisible || bar.pulled
        revealed: bar.blurred || wallpaper.revealed
        travel: bar.barHeight
        size: travel
        onCloseRequested: bar.closeRequested()
        // the mask stops new touches; one that is down stays with the window.
        // its content lets go by `enabled`, the rest here.
        onUsableChanged: if (!usable) {
            bar.endCorner(false, null)
            leftPull.cancel(true)
            rightPull.cancel(true)
            midPull.cancel(true)
            fingers.untap()
        }
    }
    Primitives.EdgePull {
        id: leftPull
        zone: "topLeft"
        by: "bar"
        owner: "bar"
        top: true
        showing: bar.mapped
        opened: true
        onEnded: bar.ended()
    }
    Primitives.EdgePull {
        id: rightPull
        zone: "topRight"
        by: "bar"
        owner: "controls"
        top: true
        // it comes out from under the bar.
        bezel: bar.barHeight - (surface ? surface.lead : 0)
        showing: bar.mapped
        surface: bar.controls
        opened: bar.controlsOpened
        onRequested: (open) => bar.controlsRequested(open)
        onEnded: bar.ended()
    }
    // the droplet comes out of the bezel itself, over the bar.
    Primitives.EdgePull {
        id: midPull
        zone: "top"
        by: "bar"
        owner: "launcher"
        top: true
        showing: bar.mapped
        surface: bar.launcher
        opened: bar.launcherOpened
        onPullingChanged: if (pulling) {
            fingers.untap()
            motion.yieldSwipe()
        }
        onRequested: (open) => bar.launcherRequested(open)
        onEnded: bar.ended()
    }

    // the band the edge blur covers from the top bezel: the bar plus a short
    // fade below it (primitives/center.ts barBand), so it ends without a seam.
    readonly property real band: Logic.barBand(barHeight)
    // how much of it is painted: it grows from the bezel as the bar comes in.
    // the notification center leaves the whole of it to the bar.
    readonly property real shownBand: band * (centerProgress > 0 ? 1 : motion.progress)

    anchors {
        top: true
        left: true
        right: true
    }

    // the bar floats over windows instead of reserving space: programs keep
    // the whole output and show through it. shell surfaces that sit below the
    // bar offset by its height themselves (shell.qml barInset). on overlay so
    // it stays reachable over fullscreen games (niri covers the top layer).
    exclusionMode: ExclusionMode.Ignore
    implicitHeight: band
    visible: mapped
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-bar"

    // taps land only on the bar's strip; the fade below it passes through.
    mask: Primitives.Cover { item: motion.usable ? strip : nothing; holes: bar.holes }
    Item { id: nothing; width: 0; height: 0 }

    // niri blurs what is behind the bar itself, in the frame it draws the
    // windows in: then the bar captures nothing and draws its veil alone. over
    // a fullscreen window nothing is blurred.
    readonly property bool blurred: niriBlur.item?.supported ?? false
    Loader {
        id: niriBlur
        source: Qt.resolvedUrl("primitives/NiriBlur.qml")
        onLoaded: {
            item.window = bar
            item.ask = Qt.binding(() => bar.isFullscreen ? null : {
                topBand: pass.topBand, topBlurMax: pass.topBlurMax,
                band: pass.band, progress: pass.progress, blurMax: pass.blurMax,
                // what the center darkens, it blurs (NotificationCenter.qml niriBlurs).
                part: bar.centerPaints ? 2 : 0, partWidth: bar.centerPaintedBand, partTop: bar.centerPaintedTop
            })
        }
    }

    // without that, the live output (niri hides the bar from capture), mipmapped for the
    // blur. the wallpaper stands in when no capture lands, and always with
    // liveBackdrop off (a frozen capture of an always-mapped bar would keep
    // whatever was on screen at login). keep the path in step with
    // ../niri/home.nix (swaybg -m fill).
    Primitives.GlassBackdrop {
        id: wallpaper
        screen: bar.screen
        mapped: bar.visible && !bar.blurred
        mipmap: true
        // 48 rows + up to 28 of right-band blur + half a level-4 texel.
        // Keep the full output's mip grid and a power-of-two UV divisor.
        compact: true
        readonly property int rows: Math.round(128 / pixelRatio)
        region: Logic.glassAligned(width, height, pixelRatio) && height * pixelRatio % 16 === 0 && height > rows
            && Math.round(rows * pixelRatio) === 128
            && (bar.band + Math.max(Logic.edgeBlurMax, Logic.barBlurMax)) * pixelRatio + 8 <= 128
            ? Qt.rect(0, 0, width, rows) : Qt.rect(0, 0, 0, 0)
        // over a fullscreen game the bar keeps its last frame rather than
        // capturing each game frame; the pass then draws its veil alone
        // (edgeveil.frag, no sampler), never that stale frame.
        active: !bar.isFullscreen
        wallpaper: "file:///etc/wallpaper.jpg"
    }

    // the notification center's progressive edge blur, turned to the top
    // bezel (primitives/shaders/edgeblur.frag top band; center.ts edgeAt):
    // blurred and darkened most at the top edge, untouched `band` px down.
    // one pass over the backdrop; it redraws only when the capture does.
    // light ink reads on it (../docs/MATERIAL.md, bezel bleed). with the
    // notification center open it adds the center's right band, which the
    // center leaves to it under the strip. the screen's corner cutouts stay
    // black over it (cornerRadius).
    ShaderEffect {
        id: pass
        readonly property Item source: wallpaper.texture
        readonly property real sourceScaleX: 1
        readonly property real sourceScaleY: wallpaper.sourceScaleY
        width: bar.width
        height: bar.shownBand
        visible: source !== null && !bar.isFullscreen && !bar.blurred
        readonly property size size: Qt.size(width, height)
        readonly property point origin: Qt.point(0, 0)
        readonly property size backdropSize: Qt.size(wallpaper.width, wallpaper.height)
        readonly property real band: bar.centerBand
        readonly property real progress: bar.centerProgress
        readonly property real blurMax: Logic.edgeBlurMax
        readonly property real veilMax: Logic.edgeVeilMax
        readonly property real texelScale: wallpaper.pixelRatio
        readonly property real topBand: bar.band * motion.progress
        readonly property real topBlurMax: Logic.barBlurMax
        readonly property real topVeilMax: Logic.barVeilMax
        readonly property real seamFade: 0
        // it gives way from the top of the fade down.
        readonly property point under: Qt.point(strip.y + strip.height + Logic.barUnder * (0.5 - bar.give), bar.give > 0 ? Logic.barUnder : 0)
        readonly property real cornerRadius: Design.Theme.t.screenCornerRadius
        fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeblur.frag.qsb")
    }
    // over niri's blur, and over a fullscreen window, where the capture is
    // frozen, the bar draws only the darkening, translucent, and what is there
    // shows through live
    // (center.ts veilAlpha): the same bands without a sampler (primitives/shaders/edgeveil.frag), so
    // no capture is bound. with the center open, its band below the strip is the center's
    // (NotificationCenter.qml seamFade): the bar draws nothing there, so
    // either surface on top composites the same (center.ts seamComposite).
    ShaderEffect {
        width: bar.width
        height: bar.shownBand
        visible: bar.isFullscreen || bar.blurred
        readonly property size size: Qt.size(width, height)
        readonly property point origin: Qt.point(0, 0)
        readonly property size backdropSize: Qt.size(wallpaper.width, wallpaper.height)
        readonly property real band: bar.centerBand
        readonly property real progress: bar.centerProgress
        readonly property real veilMax: Logic.edgeVeilMax
        readonly property real texelScale: wallpaper.pixelRatio
        readonly property real topBand: bar.band * motion.progress
        readonly property real topVeilMax: Logic.barVeilMax
        readonly property real cornerRadius: Design.Theme.t.screenCornerRadius
        readonly property real seamFade: 0
        // all of it, until the strip is the bar's; 0 would be none.
        readonly property real handoffBelow: !bar.blurred ? (bar.centerSeam ? bar.barHeight : 0)
            : bar.centerPaints ? Math.max(bar.centerPaintedTop, 0.001) : 0
        readonly property real handoffBand: bar.blurred ? bar.centerPaintedBand : bar.centerBand
        fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeveil.frag.qsb")
    }
    // the black fallback (no capture or wallpaper yet): the veil alone.
    Rectangle {
        width: bar.width
        height: bar.band * motion.progress
        visible: wallpaper.texture === null && !bar.isFullscreen && !bar.blurred
        gradient: Gradient {
            GradientStop { position: 0; color: Qt.rgba(0, 0, 0, Logic.barVeilMax) }
            GradientStop { position: 1; color: "transparent" }
        }
    }

    // the strip the bar's content and taps occupy; the fade hangs below it.
    Item {
        id: strip
        y: (motion.progress - 1) * bar.barHeight
        width: bar.width
        height: bar.barHeight
        Primitives.SlideDrag { slide: motion; upward: true }
    }

    RowLayout {
        enabled: motion.usable
        anchors.fill: strip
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

            // where it is on the output once the bar has come to rest.
            function activate() {
                const at = mapToItem(strip, 0, 0)
                bar.launcherTapped({ x: at.x, y: at.y, width: width, height: height })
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

            // up to the clock from the left, and out of the layout: whatever they do,
            // the clock stays. they take no input: a press here is one on the bar.
            Row {
                id: icons
                // each icon brings its own gap.
                anchors.right: parent.left
                anchors.verticalCenter: parent.verticalCenter
                // what the workspaces leave: a narrow output drops some.
                readonly property real room: strip.width - Design.Theme.t.space2 - Design.Theme.t.space3 - launcherButton.width
                    - workspacesLoader.width - clock.implicitWidth - Design.Theme.t.space2 * 2
                readonly property var fit: Verticals.statusFit(bar.status, room)
                // what the bar comes in with is there already; what changes while it stays is seen.
                readonly property bool animated: motion.usable && motion.still

                Repeater {
                    model: Verticals.statusIds
                    Controls.StatusIcon {
                        required property string modelData
                        objectName: "status-" + modelData
                        icon: bar.status[modelData]
                        space: icons.fit[modelData]
                        cell: Verticals.statusWidth(modelData)
                        animated: icons.animated
                    }
                }
            }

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

    // the top edge's zones, as the strips have them, and the bar's own drag.
    // A second finger cancels whichever took the first.
    Primitives.Fingers {
        id: fingers
        width: bar.width
        height: bar.barHeight
        showing: bar.mapped
        onReset: {
            bar.endCorner(false, null)
            motion.cleared()
            leftPull.reset()
            rightPull.reset()
            midPull.reset()
        }
        onLanded: (x, y, device) => {
            motion.landed(-y)
            if (bar.contacts !== 1 || !motion.usable || bar.suppressPulls) {
                bar.cancelPulls()
                return
            }
            if (device?.type !== PointerDevice.TouchScreen) return
            // Leave all three controls their own clicks. Only bare corners
            // can stand in for the strips that the bar covers.
            const on = item => item.contains(item.mapFromItem(null, x, y))
            const bare = !on(launcherMouse) && !on(clockMouse) && !on(workspacesLoader)
            if (bare) {
                const reach = Logic.lisgdEdge / bar.devicePixelRatio
                bar.corner = x <= reach ? bar.leftCorner : bar.width - x <= reach ? bar.rightCorner : null
                if (bar.corner) {
                    bar.corner.begin(x, y, device, bar.devicePixelRatio, Date.now(), null, bar.barHeight)
                    return
                }
            }
            const quarter = Logic.edgeQuarter(bar.width)
            if (x < quarter) leftPull.landed(x, y)
            else if (x >= bar.width - quarter) rightPull.landed(x, y)
            else midPull.landed(x, y, bare)
        }
        onMoved: (x, y, velocity) => {
            if (bar.corner) {
                bar.corner.move(x, y, velocity, Date.now())
                const nav = bar.navigating ? bar.corner.navigation.nav : null
                if (nav?.leg === "up") bar.endCorner(false, null)
                else if (bar.corner.following || bar.corner.cornerPull?.following || nav?.swipe.phase === "dragging") {
                    fingers.untap()
                    motion.yieldSwipe()
                }
                return
            }
            leftPull.moved(x, y)
            rightPull.moved(x, y)
            midPull.moved(x, y, velocity)
        }
        onLifted: (released, point) => {
            motion.lifted()
            bar.endCorner(released, point)
            leftPull.lifted(released)
            rightPull.lifted(released)
            midPull.lifted(released, point)
        }
        onTapped: (x, y) => {
            const on = (item) => item.contains(item.mapFromItem(null, x, y))
            if (!on(launcherMouse) && !on(clockMouse)) bar.tapped()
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

            NiriWorkspacesLoader { niriState: bar.niriState }
        }
    }
}
