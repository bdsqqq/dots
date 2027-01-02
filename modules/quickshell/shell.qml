// qtwayland takes a window whose frame callback is later than this (ms, 100 by
// default) for hidden, and draws it again once that comes. niri is late when a
// frame is, and sends a hidden window about one a second. only for the shell:
// what it starts gets the environment from before.
//@ pragma DefaultEnv QT_WAYLAND_FRAME_CALLBACK_TIMEOUT = 3000
import Quickshell
import Quickshell.Wayland
import Quickshell.Io
import Quickshell.Services.Notifications
import Quickshell.Services.Pipewire
import QtQuick

import "design" as Design
import "overlays" as Overlays
import "launcher" as Launcher
import "verticals" as Verticals
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic

ShellRoot {
    id: root

    property alias niriState: _niriState
    property bool barVisible: false
    // the bar floats over windows and reserves nothing (Bar.qml), so shell
    // surfaces that sit below it offset by this themselves: its height while
    // shown (over a fullscreen window too, where it still draws), else 0.
    function barInsetOn(screen): real { return hostOn(barHosts, screen)?.barVisible ? Design.Theme.t.barHeight : 0 }
    // who owns the screen (primitives/surfaces.ts): the launcher and the
    // control center are exclusive, latest open wins. a new owner maps only
    // after what it replaces has left, so its capture never photographs that
    // exit; notices move between slots the same way.
    property var surfaces: Logic.initialSurfaces
    readonly property bool controlCenterOpen: surfaces.granted === "controls"
    readonly property bool launcherOpen: surfaces.granted === "launcher"
    readonly property bool centerOpen: surfaces.granted === "center"
    // a volume change while surfaces settle back to none; shown after, never
    // once an owner is requested again.
    property bool osdPending: false
    // a key or IPC made the last request: its surface doesn't animate.
    property bool keyed: false
    property string launcherQuery: ""
    // the bar's icon that asked for the launcher last, or null: the next one to
    // map opens from it (Launcher.qml `asked`).
    property var launcherTrigger: null
    function aimLauncher(from): void { if (!launcherOpen) launcherTrigger = from }
    // the latest `controls detail <id>` request; a navigation, not a write.
    // ControlCenter shows it; superseded by the next request.
    property var controlsDetail: ({ id: "", output: "", seq: 0 })

    // who had the screen last. the launcher is in nobody's capture while the
    // glass is live, its own neither: until another one has mapped it still
    // counts as leaving, so asked for again it comes at once, not a settle later.
    property string lastOwner: "none"
    function occupancy(): var {
        const anyVisible = list => {
            for (let i = 0; i < list.length; i++) if (list[i] && list[i].visible) return true
            return false
        }
        return { noticesMapped: anyVisible(noticeHosts.instances), osdMapped: anyVisible(overlayHosts.instances),
            sliding: anyVisible(centerHosts.instances) ? "center" : anyVisible(controlCenters.instances) ? "controls" : anyVisible(launcherHosts.instances) || lastOwner === "launcher" && Design.Compositor.liveCapture ? "launcher" : "none" }
    }

    // `trigger`: what asked, for the event (ShellEvents.qml).
    function request(which: string, open: bool, byKey: var, trigger = undefined): void {
        keyed = byKey === true
        const was = surfaces.wanted, askedAt = Date.now()
        if (surfaces.granted !== "none") lastOwner = surfaces.granted
        // before it is planned: one that has to go can't lend its capture, so
        // with frozen glass the next waits for a clean one.
        if (which === "launcher" && open) for (let i = 0; i < launcherHosts.instances.length; i++) launcherHosts.instances[i]?.renew()
        const next = Logic.requestOwner(surfaces, which, open, occupancy())
        if (next.wanted !== "none") {
            // an owner takes the screen: cancel the osd, never replay it.
            volumeOsdDebounce.stop()
            osdPending = false
            hideVolumeOsd()
        }
        if (next.settling && !surfaces.settling) settleStarted = Date.now()
        surfaces = next
        // whoever takes the screen ends the pull of what it takes it from, also
        // one still settling.
        takePulls(next.wanted)
        // a press from before isn't one beside it.
        if (next.wanted !== was) untapOutside()
        if (next.settling) settleTimer.restart()
        else settleTimer.stop()
        // a detail request not yet shown is cancelled with the panel it
        // asked for: it never surfaces on a later open.
        if (next.wanted !== "controls" && controlsDetail.id !== "")
            controlsDetail = { id: "", output: "", seq: controlsDetail.seq + 1 }
        // later: the finger that closed it may still be on its way up.
        if (was !== "none" && next.wanted === "none" && trigger !== "pull") Qt.callLater(closed)
        // last: whatever becomes of the event, the shell has done its part.
        events.item?.asked(was, next.wanted, trigger ?? (keyed ? "ipc" : "touch"), Date.now() - askedAt)
    }

    function untapOutside(): void {
        for (const hosts of [edgeHosts, leftHosts, bottomHosts, topRightHosts, topLeftHosts, topHosts, barHosts])
            for (let i = 0; i < hosts.instances.length; i++) hosts.instances[i]?.untap()
    }

    function toggle(which: string, byKey: var, trigger = undefined): void {
        request(which, surfaces.wanted !== which, byKey, trigger)
    }

    // the surfaces that play an exit: all the owners.
    function unmapSliding(): void {
        for (const list of [centerHosts.instances, controlCenters.instances, launcherHosts.instances])
            for (let i = 0; i < list.length; i++) if (list[i] && list[i].visible) list[i].forceUnmap()
    }

    // the window of `hosts` on `screen`, or null.
    function hostOn(hosts, screen): var {
        const list = hosts.instances
        for (let i = 0; i < list.length; i++) {
            if (list[i] && list[i].screen === screen) return list[i]
        }
        return null
    }
    // the notification center on `screen`, or null.
    function centerOn(screen): var { return hostOn(centerHosts, screen) }

    // the control center's width on `screen`, for the left slot's fit.
    function controlsWidthOn(screen): real { return hostOn(controlCenters, screen)?.panelWidth ?? 0 }

    // who takes which part of an output, topmost first: the display prompt, the
    // notices, the bar, the strips, then whoever owns the screen. windows on a
    // layer stack in the order they mapped, which says nothing, so each leaves
    // out of its mask (primitives/Cover.qml) what those before it take:
    // `claims`, as rects on the output. `hosts` is its own list; none, the
    // owners', leaves out all of them.
    function claimsOver(screen, hosts): var {
        const out = []
        for (const list of [promptHosts, noticeHosts, barHosts, edgeHosts, leftHosts, bottomHosts, topRightHosts, topLeftHosts, topHosts]) {
            if (list === hosts) break
            for (const r of hostOn(list, screen)?.claims ?? []) out.push(r)
        }
        return out
    }
    // the display prompt is up on `screen`. it is drawn over what mapped before
    // it, but under what maps after: nothing else that it could overlap maps
    // until it is answered (15 s at most), then what was asked for does. what is
    // on screen already stays, and may close and turn around; the notices park.
    function prompted(screen): bool { return hostOn(promptHosts, screen)?.mine ?? false }
    // a tap on a strip or the bar's bare parts is one outside whatever is open;
    // on the open surface's own strip (`owner`), it is a tap on its margin.
    function tappedBeside(screen, owner: string): void {
        if (!popupOn(screen) || surfaces.wanted === owner) return
        if (surfaces.wanted === "controls") hostOn(controlCenters, screen)?.tappedOutside()
        else if (surfaces.wanted === "launcher") closeLauncher("outside")
        else if (surfaces.wanted === "center") request("center", false, false, "outside")
    }
    // open/close/toggle start empty; only `launcher search` prefills.
    function openLauncher(from = null, trigger = undefined): void {
        aimLauncher(from)
        launcherQuery = ""
        request("launcher", true, false, trigger)
    }
    function closeLauncher(trigger = undefined): void {
        request("launcher", false, false, trigger)
        launcherQuery = ""
    }

    // the osd's reserved bounds on `screen`, or null.
    function osdReserveOn(screen): var {
        const list = overlayHosts.instances
        for (let i = 0; i < list.length; i++) {
            if (list[i] && list[i].screen === screen) return list[i].reserved
        }
        return null
    }

    // unmapped surfaces need a few frames to leave the output before anything
    // captures into their space.
    // when the current settle began, for its watchdog (Logic.settleAction).
    property real settleStarted: 0
    property bool forcing: false
    Timer {
        id: settleTimer
        interval: 200
        onTriggered: {
            // the owners play their exit mapped (~450ms): but for the
            // launcher's (Logic.exitHolds), keep ticking until it unmaps (its unmapped() or its host's removal also restart
            // this), or the next owner would capture the exit. past the
            // watchdog, unmap it and grant anyway.
            const action = Logic.settleAction(Logic.exitHolds(root.occupancy().sliding, Design.Compositor.liveCapture), Date.now() - root.settleStarted)
            if (action === "wait") {
                restart()
                return
            }
            if (action === "force") {
                root.forcing = true
                root.unmapSliding()
                root.forcing = false
            }
            root.surfaces = Logic.settle(root.surfaces)
            if (root.osdPending) {
                root.osdPending = false
                root.showVolumeOsd()
            }
        }
    }

    function showVolumeOsd(): void {
        const action = Logic.osdAction(surfaces)
        if (action === "drop") {
            return
        }
        if (action === "defer") {
            osdPending = true
            return
        }

        const hosts = overlayHosts.instances
        for (let i = 0; i < hosts.length; i++) {
            const host = hosts[i]
            if (host && host.show && root.popupOn(host.screen)) {
                host.show(volumeOsdComponent, { timeoutMs: 2000 })
            } else host?.leave()
        }
    }

    function hideVolumeOsd(): void {
        const hosts = overlayHosts.instances
        for (let i = 0; i < hosts.length; i++) {
            const host = hosts[i]
            if (host && host.hide) {
                host.hide()
            }
        }
    }

    // wrap the osd type in a Component so OverlayHost can instantiate it.
    // why: qml types are not factory objects; createObject() lives on Component.
    Component {
        id: volumeOsdComponent

        Overlays.OsdVolume { registry: verticals }
    }

    NiriState {
        id: _niriState
        compositor: Design.Compositor
    }

    // bind the current default sink before reading reactive audio properties.
    // why: quickshell marks volume/mute invalid unless the node is tracked.
    PwObjectTracker {
        objects: Pipewire.defaultAudioSink ? [Pipewire.defaultAudioSink] : []
    }

    Timer {
        id: volumeOsdDebounce
        interval: 60
        repeat: false
        onTriggered: root.showVolumeOsd()
    }

    QtObject {
        id: volumeWatch

        property var audio: Pipewire.defaultAudioSink?.audio ?? null
        property real lastVolume: -1
        property bool lastMuted: false
        property bool hasSnapshot: false

        function syncSnapshot(): void {
            if (!audio) {
                hasSnapshot = false
                lastVolume = -1
                lastMuted = false
                return
            }

            lastVolume = audio.volume
            lastMuted = audio.muted
            hasSnapshot = true
        }

        function handleAudioChange(): void {
            if (!audio) {
                return
            }

            const volumeChanged = !hasSnapshot || Math.abs(audio.volume - lastVolume) > 0.0001
            const mutedChanged = !hasSnapshot || audio.muted !== lastMuted

            lastVolume = audio.volume
            lastMuted = audio.muted
            hasSnapshot = true

            if (!volumeChanged && !mutedChanged) return
            // decided as observed: a change under a wanted owner is dropped
            // now, so closing that owner inside the debounce can't turn it
            // into a deferred replay.
            if (Logic.osdAction(root.surfaces) === "drop") {
                volumeOsdDebounce.stop()
                return
            }
            volumeOsdDebounce.restart()
        }

        onAudioChanged: syncSnapshot()
        Component.onCompleted: syncSnapshot()
    }

    Connections {
        target: volumeWatch.audio

        function onVolumeChanged(): void {
            volumeWatch.handleAudioChange()
        }

        function onMutedChanged(): void {
            volumeWatch.handleAudioChange()
        }
    }

    // the notification center (NotificationCenter.qml): the history every
    // screen's popups record into, and `qs ipc call notifications
    // toggleCenter`, the manual toggle.
    NotificationHistory {
        id: notificationHistory
        kept: noticesKept
    }
    // carried over a shell reload, as text: the new engine takes no JS values.
    // directly under ShellRoot: quickshell 2b4501a never reaches one nested in
    // a plain object (its ReloadPropagator::onReload).
    PersistentProperties {
        id: noticesKept
        property string muted: "[]"
    }
    // the session's notification daemon: one for every screen. each server
    // object that registers makes quickshell announce everything live again,
    // so one per screen replayed popups on a hot-plug and doubled them on a
    // reload. recorded here too: with no screen, nobody else would.
    NotificationServer {
        id: notificationServer
        bodySupported: true
        actionsSupported: true
        imageSupported: true
        onNotification: notification => {
            notification.tracked = true
            notificationHistory.record(notification)
            // a reload announces what is live again: no arrival.
            if (!notification.lastGeneration) Logic.recordEvent("notification.arrive", "background", "succeeded", 0,
                { appName: notification.appName, itemCount: notificationHistory.count, reasonCode: root.quiet ? "quiet" : "" })
        }
    }
    IpcHandler {
        target: "notifications"

        function toggleCenter(): void {
            root.toggle("center", true)
            root.retire()
        }

        function open(): void {
            root.openNow("center")
        }

        function close(): void {
            root.closeNow("center", true)
        }
    }

    Variants {
        id: centerHosts
        model: Quickshell.screens

        NotificationCenter {
            required property var modelData
            screen: modelData
            keyed: root.keyed
            isOpen: root.centerOpen && root.popupOn(modelData) && (!root.prompted(modelData) || mapped)
            keyboardYield: root.displaysPromptOwner !== ""
            history: notificationHistory
            readonly property var bar: root.hostOn(barHosts, modelData)
            topInset: root.barInsetOn(modelData)
            paintInset: bar?.centerInset ?? 0
            barFade: bar?.centerFade ?? 0
            barBlurred: bar?.blurred ?? false
            holes: visible ? root.claimsOver(modelData) : []
            barVeiled: root.niriState.fullscreenOn(modelData)
            onCloseRequested: root.request("center", false, false, "dismiss")
            onUnmapped: if (root.surfaces.settling) settleTimer.restart()
            onEnded: root.edgeEndedAt = Date.now()
            // its screen left mid-exit: unmapped() never comes; re-check.
            Component.onDestruction: if (root.surfaces.settling) settleTimer.restart()
        }
    }

    // a strip per output, or the bar while it covers the top ones. for
    // contacts that miss both, use niri's observations or legacy lisgd.
    property real edgeEndedAt: -Infinity
    property var navigationEndedAt: ({})
    // every pull on the owners; the bar shares the screen with any.
    function ownerPulls(): var {
        const out = []
        for (const hosts of [edgeHosts, bottomHosts, topRightHosts, topHosts, barHosts]) {
            const list = hosts.instances
            for (let i = 0; i < list.length; i++) for (const pull of list[i] ? list[i].pulls ?? [list[i]] : []) out.push(pull)
        }
        return out
    }
    // end the pulls of the surfaces that aren't `wanted`.
    function takePulls(wanted: string): void {
        for (const pull of ownerPulls()) if (pull.owner !== wanted) pull.take()
    }
    // asked for by name: a finger still pulling it out no longer decides.
    function openNow(which: string): void {
        request(which, true, true)
        for (const pull of ownerPulls()) if (pull.owner === which && pull.pulling) pull.take()
        retire()
    }
    // closed by name. one that isn't there closes nothing, and ends no finger's pull.
    function closeNow(which: string, byKey: var, trigger = undefined): void {
        const there = surfaces.wanted === which
        request(which, false, byKey, trigger)
        if (there) retire()
    }
    // a surface was asked for by name, or closed: no finger has to do with it or with an
    // edge any more. a lift can get lost, and that finger would stay in the way.
    function retire(): void {
        // lisgd still has to find the finger it will report (edgeFollowing).
        if (!edgeStreamEnabled) return
        edgeStream.cancel()
        for (const hosts of [launcherHosts, controlCenters, centerHosts, edgeHosts, leftHosts, bottomHosts, topRightHosts, topLeftHosts, topHosts, barHosts])
            for (const w of hosts.instances) w?.retire()
    }
    function closed(): void { if (surfaces.wanted === "none") retire() }
    // the screens went off, one turned or left: no lift will come of what was down. a
    // panel dragged out of sight is closed, or it would be back with the screen.
    readonly property var outputs: !edgeStreamEnabled ? [] : [niriState.monitorsOn].concat(Quickshell.screens.map(s => [s.name, s.width, s.height, s.orientation]))
    onOutputsChanged: {
        const wanted = surfaces.wanted
        if ({ controls: controlCenters, center: centerHosts }[wanted]?.instances.some(w => w?.slide.hidden && w.slide.held)) request(wanted, false, false, "dismiss")
        retire()
    }
    function edgeFollowing(zone: string): bool {
        for (const hosts of [edgeHosts, navigationHosts, topRightHosts, topLeftHosts, topHosts, barHosts, centerHosts, controlCenters, launcherHosts]) {
            const list = hosts.instances
            for (let i = 0; i < list.length; i++) {
                const w = list[i]
                if (hosts === navigationHosts) {
                    if (w?.fallbacks[zone]) return true
                } else if (w?.following && !(hosts === edgeHosts && w.ownsRight)) return true
            }
        }
        return false
    }
    // lisgd can't say where along the top a swipe was, only which corner it was
    // in or that it wasn't: "top" is the launcher's wherever no pull was followed.
    function edgeFallback(zone: string): void {
        if (edgeStreamEnabled) return
        const owner = { right: "center", topRight: "controls", topLeft: "bar", top: "launcher" }[zone]
        if (!owner) {
            Logic.recordEvent("edge.pull", "interactive", "failed", 0, { trigger: "fallback", reasonCode: "unknown_zone" })
            return
        }
        const endedAt = Math.max(edgeEndedAt, navigationEndedAt[zone] ?? -Infinity)
        const to = Logic.edgeFallback(edgeFollowing(zone), endedAt, owner === "bar" ? barVisible : surfaces.wanted === owner, Date.now())
        if (to !== "open") {}
        else if (owner === "bar") barVisible = true
        else if (owner === "launcher") openLauncher(null, "fallback")
        else request(owner, true, false, "fallback")
        Logic.recordEvent("edge.pull", "interactive", to === "open" ? "succeeded" : "skipped", 0, { zone: zone, trigger: "fallback", toState: to, reasonCode: to === "open" ? "" : to })
    }
    // only the session that retired lisgd's one-finger navigation enables this route.
    readonly property bool navigationEnabled: Quickshell.env("QS_NAVIGATION") === "1"
    readonly property bool edgeStreamEnabled: navigationEnabled && Quickshell.env("QS_EDGE_STREAM") === "1"
    readonly property alias edgeStreamReady: edgeStream.ready
    EdgeStream {
        id: edgeStream
        enabled: root.edgeStreamEnabled && root.niriState.ready && root.niriState.monitorsOn !== false
        busy: enabled && [edgeHosts, leftHosts, bottomHosts, topHosts, topLeftHosts, topRightHosts, barHosts,
            centerHosts, controlCenters, launcherHosts].some(hosts => hosts.instances.some(w => (w?.contacts ?? w?.slide?.swipe.fingers) > 0 && (hosts === barHosts || !w.slide?.hidden)))
        stripFor: root.observedStrip
        onDisconnected: {
            for (const nav of navigationHosts.instances) nav?.streamLost()
        }
    }

    function observedStrip(e): var {
        const screen = Quickshell.screens.find(s => s.name === e.output)
        if (!screen || Math.abs(screen.width - e.width) >= 1 || Math.abs(screen.height - e.height) >= 1
            || e.x < 0 || e.x > e.width || e.y < 0 || e.y > e.height) return null
        const start = Logic.navStart(e.x, e.y, e.width, e.height, e.scale)
        const quarter = Logic.edgeQuarter(screen.width)
        if (!popupOn(screen)) return e.y <= Logic.lisgdEdge / e.scale && e.x < quarter ? hostOn(topLeftHosts, screen) : null
        if (start === "top") return hostOn(e.x < quarter ? topLeftHosts : e.x >= screen.width - quarter ? topRightHosts : topHosts, screen)
        if (start === "bottom") return hostOn(bottomHosts, screen)
        if (start === "left") return hostOn(leftHosts, screen)
        if (start === "right") return hostOn(edgeHosts, screen)
        return null
    }
    Variants {
        id: navigationHosts
        model: root.navigationEnabled ? Quickshell.screens : []

        Navigation {
            required property var modelData
            screen: modelData
            navigationState: root.popupOn(modelData) ? root.niriState.navigationState : null
            overviewOverGame: root.edgeStreamReady && navigationState?.overview === true && !root.niriState.clearOn(modelData)
            blocked: [topHosts, topLeftHosts, topRightHosts, barHosts].some(hosts => {
                const w = root.hostOn(hosts, modelData)
                return w?.contacts > (w?.navigating ? 1 : 0)
            })
            onFallbackEnded: zone => root.navigationEndedAt[zone] = Date.now()
        }
    }
    component ShellStrip: EdgeStrips {
        id: strip
        suppress: edgeStream.conflict
        mapped: shown || (root.edgeStreamReady && root.popupOn(screen)
            && root.niriState.navigationState?.overview === false && root.niriState.fullscreenOn(screen) && nativeDrag)
        Connections {
            target: edgeStream
            function onOutputsChanged(): void {
                strip.nativeTouch = false
                strip.nativeDrag = false
            }
        }
    }
    component CornerPull: Primitives.EdgePull {
        required property var host
        zone: "right"
        by: host.streamSize ? "stream" : "strip"
        owner: "center"
        showing: host.mapped
        observed: host.observed
        bezel: observed ? host.extent.width : host.width
        surface: root.centerOn(host.screen)?.slide ?? null
        opened: root.surfaces.wanted === "center"
        onPullingChanged: if (pulling) {
            host.untap()
            if (host.nativeTouch) host.nativeDrag = true
        }
        onFinished: to => {
            if (to === "taken" && host.ownsRight) host.navigation.cancel()
            if (to === "taken" || (to === "cancelled" && host.navigation?.nav.swipe.phase !== "dragging"))
                host.nativeDrag = false
        }
        onRequested: open => root.request("center", open, false, "pull")
    }
    component NavigationStrip: ShellStrip {
        required property var modelData
        screen: modelData
        navigation: root.hostOn(navigationHosts, modelData)
        // niri's overview owns its touches. the existing overlay is the
        // only route back when a fullscreen game still covers the workspace.
        shown: root.popupOn(modelData) && (root.niriState.clearOn(modelData)
            || (zone === "bottom" && navigation?.overviewOverGame === true))
        holes: root.claimsOver(modelData, edgeHosts)
        onTapped: root.tappedBeside(modelData, owner)
    }
    Variants {
        id: leftHosts
        model: root.navigationEnabled ? Quickshell.screens : []
        NavigationStrip { zone: "left" }
    }
    Variants {
        id: bottomHosts
        model: root.navigationEnabled ? Quickshell.screens : []
        NavigationStrip {
            id: bottom
            zone: "bottom"
            readonly property var pulls: [bottomCenter]
            cornerPull: CornerPull { id: bottomCenter; host: bottom }
        }
    }
    Variants {
        id: edgeHosts
        model: Quickshell.screens

        NavigationStrip {
            owner: "center"
            surface: root.centerOn(modelData)?.slide ?? null
            opened: root.surfaces.wanted === "center"
            onRequested: (open) => root.request("center", open, false, "pull")
            onEnded: if (!ownsRight) root.edgeEndedAt = Date.now()
        }
    }
    Variants {
        id: topRightHosts
        model: Quickshell.screens

        ShellStrip {
            id: topRight
            required property var modelData
            readonly property var bar: root.hostOn(barHosts, modelData)
            screen: modelData
            zone: "topRight"
            readonly property var pulls: [topRight, centerPull]
            navigation: root.hostOn(navigationHosts, modelData)
            cornerPull: navigation ? centerPull : null
            CornerPull { id: centerPull; host: topRight }
            shown: root.popupOn(modelData) && root.niriState.clearOn(modelData)
            // under the bar it is the bar's, once this finger has lifted, and
            // for as long as the bar takes any.
            live: following || !bar || !bar.usable
            owner: "controls"
            surface: root.hostOn(controlCenters, modelData)?.slide ?? null
            opened: root.surfaces.wanted === "controls"
            holes: root.claimsOver(modelData, edgeHosts)
            onTapped: root.tappedBeside(modelData, owner)
            onRequested: (open) => root.request("controls", open, false, "pull")
            onEnded: root.edgeEndedAt = Date.now()
        }
    }
    Variants {
        id: topLeftHosts
        model: Quickshell.screens

        ShellStrip {
            required property var modelData
            readonly property var bar: root.hostOn(barHosts, modelData)
            screen: modelData
            zone: "topLeft"
            // The bar stays on every output. A primary change cancels
            // navigation, but the original output still needs the lift.
            navigation: root.popupOn(modelData) || navigating || topCorner ? root.hostOn(navigationHosts, modelData) : null
            shown: root.niriState.clearOn(modelData)
            live: following || !bar || !bar.usable
            owner: "bar"
            surface: bar ? bar.slide : null
            opened: root.barVisible
            holes: root.claimsOver(modelData, edgeHosts)
            onTapped: root.tappedBeside(modelData, owner)
            onRequested: (open) => root.barPulled = open ? modelData.name : ""
            // the bar is every output's, so the others wait for the release.
            onFinished: (to) => {
                if (to === "open") root.barVisible = true
                root.barPulled = ""
            }
            onEnded: root.edgeEndedAt = Date.now()
        }
    }
    Variants {
        id: topHosts
        model: Quickshell.screens

        ShellStrip {
            required property var modelData
            readonly property var bar: root.hostOn(barHosts, modelData)
            screen: modelData
            zone: "top"
            shown: root.popupOn(modelData) && root.niriState.clearOn(modelData)
            live: following || !bar || !bar.usable
            owner: "launcher"
            previewAllowed: live && root.surfaces.wanted === "none"
            surface: root.hostOn(launcherHosts, modelData)?.slide ?? null
            opened: root.surfaces.wanted === "launcher"
            holes: root.claimsOver(modelData, edgeHosts)
            onTapped: root.tappedBeside(modelData, owner)
            onRequested: (open) => open ? root.openLauncher(null, "pull") : root.closeLauncher("pull")
            onEnded: root.edgeEndedAt = Date.now()
        }
    }
    // the output whose bar a finger is pulling out, or "".
    property string barPulled: ""
    IpcHandler {
        target: "edge"

        // lisgd, ../niri/home.nix.
        function fallback(zone: string): void {
            root.edgeFallback(zone)
        }
    }

    // quickshell watches .qml files, not the .js they import: whoever changed only
    // those asks for the reload. later, as it ends the engine that answers.
    IpcHandler {
        target: "shell"

        function reload(): void {
            Qt.callLater(() => Quickshell.reload(false))
        }
    }

    // springs moving or held (primitives/Fluid.qml): 0 when idle.
    IpcHandler {
        target: "fluid"

        function active(): int {
            return Design.Motion.active
        }
    }

    IpcHandler {
        target: "control-center"

        function toggleControlCenter(): void {
            root.toggle("controls", true)
            root.retire()
        }

        function open(): void {
            root.openNow("controls")
        }

        function close(): void {
            root.closeNow("controls", true)
        }
    }

    // the screen shell popups (launcher, control center, notification center
    // and popups, the volume osd) open on: the primary display
    // (verticals/displays.ts primaryOf; niri has no primary, the shell
    // defines it), else niri's focused output, else the first screen. the bar
    // stays on every output. the smallest change: each per-screen Variants
    // still makes one instance per screen; only this one's opens.
    readonly property string popupScreen: {
        const names = Quickshell.screens.map(s => s.name)
        const p = verticals.displaysPrimary
        if (names.indexOf(p) >= 0) return p
        const focus = root.niriState.focusedOutput
        if (names.indexOf(focus) >= 0) return focus
        return names[0] ?? ""
    }
    onPopupScreenChanged: if (edgeStreamEnabled) edgeStream.cancel()
    function popupOn(screen): bool {
        return !!screen && (root.popupScreen === "" || screen.name === root.popupScreen)
    }

    // do not disturb (verticals/dnd.ts): null until its saved state is read.
    readonly property var quiet: verticals.stateOf("dnd")?.on ?? null

    // one registry for every screen: one provider per vertical, so nothing
    // polls twice (docs/CONTROLS.md, "the vertical owns behavior").
    Verticals.Registry {
        id: verticals
        niriState: root.niriState
        focusedOutput: root.niriState.focusedOutput
    }

    // `qs ipc call controls invoke wifi setEnabled false`: the input is JSON
    // text, run through the same parser and checks as a tap. returns JSON:
    // {"accepted":"wifi-3"} (a request id, not success) or {"error":…}.
    IpcHandler {
        target: "controls"

        function invoke(id: string, op: string, input: string): string {
            return verticals.invokeJson(id, op, input)
        }

        function read(id: string): string {
            return verticals.read(id)
        }

        // pending → applied (fresh matching readback) or failed.
        function status(request: string): string {
            return verticals.status(request)
        }

        // navigation only: opens the control center at that vertical.
        function detail(id: string): string {
            if (!verticals.has(id)) return JSON.stringify({ error: "unknown" })
            root.openNow("controls")
            // one output answers: the popup screen (the primary display). the
            // others never take keyboard focus.
            const output = root.popupScreen
            root.controlsDetail = { id: id, output: output, seq: root.controlsDetail.seq + 1 }
            return JSON.stringify({ shown: id })
        }
    }

    IpcHandler {
        target: "bar"

        function toggle(): void {
            root.barVisible = !root.barVisible
        }

        function show(): void {
            root.barVisible = true
        }

        function hide(): void {
            const shown = root.barVisible
            root.barVisible = false
            // a finger still pulling it out would show it again as it lifts.
            for (const strip of topLeftHosts.instances) {
                const there = shown || strip.pulling
                strip.take()
                if (there && root.edgeStreamEnabled) strip.retire()
            }
        }
    }

    IpcHandler {
        target: "launcher"

        function toggle(): void {
            root.aimLauncher(null)
            root.launcherQuery = ""
            root.toggle("launcher", false, "ipc")
            root.retire()
        }

        function open(): void {
            root.aimLauncher(null)
            root.launcherQuery = ""
            root.openNow("launcher")
        }

        function close(): void {
            root.closeNow("launcher", false, "ipc")
            root.launcherQuery = ""
        }

        // open with text already typed, e.g. `qs ipc call launcher search "volume 80"`.
        // why: lets keybinds and scripts jump straight to a result.
        function search(query: string): void {
            root.aimLauncher(null)
            root.openNow("launcher")
            root.launcherQuery = query
        }
    }

    // keep ipc for explicit callers, but source osd from pipewire changes too.
    IpcHandler {
        target: "volume"

        function showOsd(): void {
            root.showVolumeOsd()
        }
    }

    Variants {
        id: barHosts
        model: Quickshell.screens

        Bar {
            required property var modelData
            suppressPulls: edgeStream.conflict
            leftCorner: root.navigationEnabled && root.popupOn(modelData) ? root.hostOn(topLeftHosts, modelData) : null
            rightCorner: root.navigationEnabled && root.popupOn(modelData) ? root.hostOn(topRightHosts, modelData) : null
            screen: modelData
            niriState: root.niriState
            controlCenterOpen: root.controlCenterOpen
            readonly property bool mayMap: (!root.prompted(modelData) || mapped) && !root.hostOn(overlayHosts, modelData)?.holdsBar
            barVisible: root.barVisible && mayMap
            pulled: root.barPulled === modelData.name && mayMap
            onCloseRequested: root.barVisible = false
            controls: root.popupOn(modelData) ? root.hostOn(controlCenters, modelData)?.slide ?? null : null
            controlsOpened: root.surfaces.wanted === "controls"
            onControlsRequested: (open) => root.request("controls", open, false, "pull")
            launcher: root.popupOn(modelData) ? root.hostOn(launcherHosts, modelData)?.slide ?? null : null
            launcherOpened: root.surfaces.wanted === "launcher"
            previewAllowed: root.surfaces.wanted === "none"
            onLauncherRequested: (open) => open ? root.openLauncher(null, "pull") : root.closeLauncher("pull")
            onLauncherTapped: (icon) => root.surfaces.wanted === "launcher" ? root.closeLauncher("bar") : root.openLauncher(icon, "bar")
            holes: root.claimsOver(modelData, barHosts)
            crossed: [controlCenters, noticeHosts, launcherHosts].some(hosts => root.hostOn(hosts, modelData)?.visible ?? false)
            onTapped: root.tappedBeside(modelData, "")
            onEnded: root.edgeEndedAt = Date.now()
            status: verticals.barStatus
            // the battery is only read while something shows it.
            // the key is this bar's own, kept: an unplugged output has lost its
            // name by the time this goes, and one back in at once has it again.
            property string batteryKey: ""
            onStatusHeld: (on) => {
                if (on) batteryKey = "card:bar-" + Math.random().toString(36).slice(2)
                verticals.hold("battery", batteryKey, on)
            }
            // the center leaves the strip to the bar, which draws its band there.
            readonly property var center: root.centerOn(modelData)
            // over niri's blur the center needs nothing of the bar (NotificationCenter.qml niriBlurs).
            readonly property bool sharesBand: !!center && !center.niriBlurs
            centerBand: sharesBand && center.visible ? center.band : 0
            centerProgress: sharesBand && center.visible ? center.edgeProgress : 0
            centerSeam: sharesBand && center.seamShown
            centerPaints: sharesBand && center.paints
            centerPaintedTop: center ? center.paintedTop : 0
            centerPaintedBand: center ? center.paintedBand : 0
            onControlCenterToggled: root.toggle("controls", false, "bar")
        }
    }

    // over the apps without dimming them; a tap outside closes it.
    Variants {
        id: controlCenters
        model: Quickshell.screens

        ControlCenter {
            required property var modelData
            screen: modelData
            keyed: root.keyed
            isOpen: root.controlCenterOpen && root.popupOn(modelData) && (!root.prompted(modelData) || mapped)
            registry: verticals
            detailRequest: root.controlsDetail
            onStandingChanged: if (isOpen) root.untapOutside()
            topInset: root.barInsetOn(modelData)
            bar: root.hostOn(barHosts, modelData)
            holes: mapped ? root.claimsOver(modelData) : []
            overFullscreen: !root.niriState.clearOn(modelData)
            // the revert prompt owns the keyboard while it's up.
            keyboardYield: root.displaysPromptOwner !== ""
            onCloseRequested: root.request("controls", false, false, "dismiss")
            onUnmapped: if (root.surfaces.settling) settleTimer.restart()
            onEnded: root.edgeEndedAt = Date.now()
            Component.onDestruction: if (root.surfaces.settling) settleTimer.restart()
        }
    }

    // the one screen whose revert prompt takes the keyboard: the output the
    // change touched, else niri's focused one, else the first screen (the
    // same screen DisplayRevert's `fallback` shows on). "" with no prompt.
    readonly property string displaysPromptOwner: {
        const p = verticals.displaysPrompt
        if (p === null) return ""
        const names = Quickshell.screens.map(s => s.name)
        if (names.indexOf(p.output) >= 0) return p.output
        const focus = root.niriState.focusedOutput
        if (names.indexOf(focus) >= 0) return focus
        return names[0] ?? ""
    }

    // "keep this display setting?": on the output a display change touched
    // and the focused one (verticals/DisplaysProvider.qml owns the clock).
    Variants {
        id: promptHosts
        model: Quickshell.screens

        Overlays.DisplayRevert {
            required property var modelData
            screen: modelData
            outputName: modelData.name
            prompt: verticals.displaysPrompt
            left: verticals.displaysPromptLeft
            focusedOutput: root.niriState.focusedOutput
            owner: root.displaysPromptOwner === modelData.name
            fallback: {
                const p = verticals.displaysPrompt
                const names = Quickshell.screens.map(s => s.name)
                return p !== null && names.indexOf(p.output) < 0 && names.indexOf(focusedOutput) < 0 && names[0] === modelData.name
            }
            onKeep: verticals.displaysKeep()
            onRevert: verticals.displaysRevert()
        }
    }

    // runs what the launchers' commands do. by its path for the same reason as
    // `events` below, and a property: that one's place among the children stays.
    readonly property Loader launcherRunner: Loader {
        source: "launcher/Runner.qml"
        onLoaded: item.registry = verticals
    }

    // one launcher per screen, all driven by the same open state.
    Variants {
        id: launcherHosts
        model: Quickshell.screens

        Launcher.Launcher {
            required property var modelData
            screen: modelData
            isOpen: root.launcherOpen && root.popupOn(modelData) && (!root.prompted(modelData) || mapped)
            keyboardYield: root.displaysPromptOwner !== ""
            asked: root.launcherTrigger
            requestedQuery: root.launcherQuery
            registry: verticals
            runner: root.launcherRunner.item
            holes: visible ? root.claimsOver(modelData) : []
            onCloseRequested: root.closeLauncher("dismiss")
            // nobody waited for it (exitHolds): what comes is not put off again.
            onUnmapped: if (root.surfaces.settling && Logic.exitHolds("launcher", Design.Compositor.liveCapture)) settleTimer.restart()
            onEnded: root.edgeEndedAt = Date.now()
            Component.onDestruction: if (root.surfaces.settling) settleTimer.restart()
        }
    }

    Variants {
        model: Quickshell.screens

        ScreenCorners {
            required property var modelData
            screen: modelData
        }
    }

    Variants {
        id: noticeHosts
        model: Quickshell.screens

        NotificationPopups {
            required property var modelData
            screen: modelData
            // held unmapped while moving between slots; parked under the
            // launcher, under the display prompt, or where the left slot can't
            // fit beside the controls. all of them go for the prompt, not only
            // later ones: the stack remaps when its last row has left, over the
            // prompt, and one it covers would run out unread.
            mode: root.surfaces.moving || !root.popupOn(modelData) || root.prompted(modelData)
                ? "parked"
                : Logic.noticeMode(root.surfaces, Logic.fitsLeft(modelData.width, root.controlsWidthOn(modelData), popupWidth))
            reserve: root.osdReserveOn(modelData)
            history: notificationHistory
            server: notificationServer
            quiet: root.quiet
            holes: root.claimsOver(modelData, noticeHosts)
            topInset: root.barInsetOn(modelData)
        }
    }

    // per-screen overlay host for OSDs
    Variants {
        id: overlayHosts
        model: Quickshell.screens

        Overlays.OverlayHost {
            required property var modelData
            screen: modelData
            turned: (verticals.stateOf("displays")?.outputs ?? []).find(o => o.builtin && o.enabled && o.name === modelData.name)?.transform ?? ""
            topInset: root.barInsetOn(modelData)
            holes: visible ? root.claimsOver(modelData) : []
            taken: (root.hostOn(promptHosts, modelData)?.claims ?? []).concat(root.hostOn(noticeHosts, modelData)?.column ?? [])
        }
    }
    // before qt deletes the windows, whose own ends would say "cancelled".
    Component.onDestruction: Logic.leaveEvents()
    // what happened, for Axiom. last: a reload pairs these children by place.
    // by its path, not as a type: a reload that starts while files are still being
    // copied may not know a new type yet, and then keeps the old shell for good.
    Loader {
        id: events
        source: "ShellEvents.qml"
        onLoaded: {
            item.slideOf = root.eventSlide
            item.itemsOf = root.eventItems
            item.frameBudget = root.eventBudget
            item.forced = () => root.forcing
        }
    }
    readonly property var eventSlide: surface => root.hostOn({ launcher: launcherHosts, controls: controlCenters, center: centerHosts }[surface],
            Quickshell.screens.find(s => root.popupOn(s)))?.slide ?? null
    readonly property var eventItems: surface => surface === "center" ? notificationHistory.count
            : surface === "launcher" ? root.hostOn(launcherHosts, Quickshell.screens.find(s => root.popupOn(s)))?.shown.length : undefined
    readonly property var eventBudget: () => Logic.refreshBudget(verticals.stateOf("displays"), root.popupScreen)
}
