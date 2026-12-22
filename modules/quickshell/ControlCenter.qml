// ControlCenter.qml
// the control center: a right-aligned grid of five clear glass tiles over a
// snapshot of the output taken as the window maps (primitives/GlassBackdrop.qml).
// four 88px columns, 12px gaps, 16px padding (420); a 2×2 connectivity tile
// (wi-fi and bluetooth radios, status), two 2×1 pills (output, battery), then
// 4×1 display and sound slider cards. narrow screens get two columns, every
// tile spanning both (controlcenter/grid.ts). see docs/MATERIAL.md,
// "control center · 1280×800 landscape".
//
// the tiles stay separate lenses: merge 0 is a plain minimum, so each 12px gap
// stays open (shadow, no face or rim; primitives/glass.ts), and no slab joins
// them. one painter draws all five outlines behind the scrolling grid; the
// window takes taps only over the tiles. tiles rest at their span and never
// grow: a disclosure (connectivity's list, the output and battery pills)
// opens one expansion above the grid (controlcenter/ExpansionLayer.qml,
// docs/CONTROLS.md "place it"); the slot stays put and nothing reflows.
//
// @prop isOpen - controlled by the shell

import Quickshell
import Quickshell.Wayland
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "controlcenter" as Controlcenter
import "controlcenter/GridLogic.js" as Grid
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols

PanelWindow {
    id: controlCenter

    // PanelWindow already has `screen`; redeclaring it as a var shadowed the
    // window's own, so the snapshot could sample another output.
    required screen
    property bool isOpen: false
    // px to keep clear at the top: the bar's height while it shows, else 0.
    property real topInset: 0
    // verticals/Registry.qml, shared by every screen. wi-fi reads and writes
    // through it; the other tiles still use their modules until D2b.
    required property var registry
    // { id, seq } from `controls detail`: opens that vertical's detail card,
    // lifted out of the slot that shows it.
    property var detailRequest: ({ id: "", seq: 0 })
    // another surface owns the keyboard (the display revert prompt,
    // shell.qml): an open card drops to on-demand focus so the prompt's
    // exclusive grab wins, and takes it back once the prompt goes.
    property bool keyboardYield: false
    // only the output the request names (niri's focused one, shell.qml);
    // a request for no particular output ("") is anyone's, like before.
    // computed here, not as a binding: a binding read inside this handler
    // can still hold the previous request's answer.
    function ownsDetail(r) {
        return r.id !== "" && (!r.output || (screen !== null && r.output === screen.name))
    }
    // a request is consumed once the panel is granted (isOpen), latest seq
    // only: one made before the grant waits for it, one cancelled before
    // it (shell.qml clears the request) never shows on a later open. an
    // output that doesn't own the latest request drops its own card, so
    // only the owner keeps keyboard focus.
    property int consumedSeq: 0
    function consumeDetail() {
        const r = detailRequest
        if (!isOpen || r.seq <= consumedSeq) return
        consumedSeq = r.seq
        if (ownsDetail(r)) openDetail(r.id)
        else closeExpansion()
    }
    onDetailRequestChanged: consumeDetail()
    readonly property var wifi: registry.stateOf("wifi")
    readonly property bool wifiOn: wifi !== null && wifi.enabled
    readonly property var wifiPending: registry.pendingFor("wifi")
    readonly property var wifiNetworks: wifiOn ? wifi.networks : []
    function wifiName(id) {
        const n = wifiNetworks.find(r => r.id === id)
        return n ? n.name : ""
    }
    // "loading" | "unavailable" | "ready": unavailable isn't "off".
    readonly property var wifiAvail: registry.avail["wifi"] ?? { status: "loading" }

    // feedback stays in place, in the tile's own ink: an immediate refusal
    // (`invoke` returned an error) shows for a few seconds on the row or the
    // title; a failed request shows until the panel closes or another finishes.
    property var wifiNote: null // { key: row id | "power", text }
    property string wifiSeenFailure: ""
    readonly property var wifiFailure: {
        const f = registry.failureFor("wifi")
        return f && f.id !== wifiSeenFailure ? f : null
    }
    onIsOpenChanged: if (!isOpen) {
        wifiSeenFailure = wifiFailure ? wifiFailure.id : wifiSeenFailure
        wifiNote = null
        gridNote = null
        gridMine = ({})
        // closing the panel drops the expansion outright, no collapse.
        expanded = ""
        wantedRoute = []
        expansion.snapClosed()
        route = []
    } else consumeDetail()
    Timer {
        id: wifiNoteClear
        interval: 4000
        onTriggered: controlCenter.wifiNote = null
    }
    // operation-specific text (verticals/wifi.ts wifiMessage): a blocked
    // power-on isn't "needs a password".
    function wifiText(op, reason) {
        return registry.wifiText(op, reason, wifi === null || wifi.hardware !== false)
    }
    function wifiInvoke(key, op, input) {
        const r = registry.invoke("wifi", op, input)
        if (r && r.error) {
            wifiNote = { key: key, text: wifiText(op, r.error) }
            wifiNoteClear.restart()
        } else {
            wifiNote = null
            // a retry clears the old failure's text; the new request owns the row.
            if (wifiFailure) wifiSeenFailure = wifiFailure.id
        }
    }
    // what a network row says under its name, if anything.
    function wifiRowDetail(row) {
        if (wifiNote && wifiNote.key === row.id) return wifiNote.text
        const f = wifiFailure
        if (f && f.op === "connect" && f.input === row.id) return wifiText(f.op, f.reason)
        if (registry.needsCredentials(row)) return "password"
        return ""
    }
    // the grid's own sliders and switches (sound mute/volume, display level):
    // a refusal says so in the card's header for a few seconds, and a
    // volume change made while the last one awaits confirmation waits for
    // it, the latest one winning, instead of being refused as busy.
    property var gridNote: null // { id, text }
    // the request each grid header sent last, per vertical: its later
    // failure (a write that didn't stick) shows in the same header, worded
    // like a refusal (registry.ts gridText), until the next one or close.
    property var gridMine: ({})
    function gridText(id) {
        return registry.gridText(id, gridMine[id] ?? "", gridNote && gridNote.id === id ? gridNote.text : "")
    }
    Timer {
        id: gridNoteClear
        interval: 4000
        onTriggered: controlCenter.gridNote = null
    }
    function gridInvoke(id, op, input) {
        const r = registry.invoke(id, op, input)
        if (r && r.error) {
            gridNote = { id: id, text: registry.failText(id, op, r.error) }
            gridNoteClear.restart()
        } else {
            if (gridNote && gridNote.id === id) gridNote = null
            const next = Object.assign({}, gridMine)
            next[id] = r && r.accepted ? r.accepted : ""
            gridMine = next
        }
        return r
    }
    property var volumeQueued: null
    readonly property var soundPending: registry.pendingFor("sound")
    function setVolume(call) {
        if (soundPending !== null) { volumeQueued = call; return }
        volumeQueued = null
        gridInvoke("sound", call.op, call.input)
    }
    onSoundPendingChanged: if (soundPending === null && volumeQueued !== null) {
        const c = volumeQueued
        Qt.callLater(() => controlCenter.setVolume(c))
    }

    // the rows the list shows: the six strongest. a failure on any other row
    // (gone, or pushed down by signal) shows on the title instead. none while
    // the list is closed: signal readings would rebuild hidden rows and draw.
    readonly property var wifiShown: isOpen && lifted === "connectivity" ? wifiNetworks.slice(0, 6) : []
    readonly property string wifiTitle: {
        if (wifiPending !== null && wifiPending.op === "setEnabled") return "wi-fi…"
        if (wifiNote && wifiNote.key === "power") return "wi-fi " + wifiNote.text
        if (wifiFailure && wifiFailure.op === "setEnabled") return "wi-fi " + wifiText(wifiFailure.op, wifiFailure.reason)
        // a failure whose row is gone (a joined network that left the list)
        // says so on the title instead of vanishing with the row.
        if (wifiFailure && wifiFailure.op === "connect" && !wifiShown.some(n => n.id === wifiFailure.input))
            return "wi-fi · " + wifiText(wifiFailure.op, wifiFailure.reason)
        if (wifiAvail.status === "loading") return "wi-fi…"
        if (wifiAvail.status === "unavailable") return "wi-fi unavailable"
        if (!wifiOn) return "wi-fi off"
        return wifi.current !== null ? wifiName(wifi.current) : "not connected"
    }

    // a detail card listing rows holds its vertical's discovery (wi-fi's
    // scanner) under this key while it exists.
    readonly property string holdKey: "controlcenter-" + (screen ? screen.name : "")

    // the one open expansion, by slot: "" | "connectivity" | "output" |
    // "battery" | "display" | "sound". a tap outside the card, Esc or the
    // panel closing clears it; back pops `route`.
    property string expanded: ""
    // where the card is headed, a stack: ["group"], ["group", "wifi"],
    // ["sound"]… and what it shows now (`route`). they differ while another
    // slot's card still collapses (the old content stays until it's in) or
    // the card is closing (wanted [], route kept). back pops both; popping
    // the last collapses the card into its slot.
    property var wantedRoute: []
    property var route: []
    readonly property string shownView: route.length > 0 ? route[route.length - 1] : ""
    // the displayed route follows the wanted one once its slot is the one out.
    function syncRoute() {
        if (expanded !== "" && expanded === lifted && wantedRoute.length > 0) route = wantedRoute
    }
    onLiftedChanged: if (lifted === "") route = []; else syncRoute()
    // which slot lifts for a vertical's detail.
    function slotFor(id) {
        switch (id) {
            case "wifi": case "bluetooth": return "connectivity"
            case "sound": return expanded === "sound" ? "sound" : "output"
            case "battery": return "battery"
            case "display": return "display"
            // one output: no displays tile, so the brightness tile lifts
            // the card (built-in rotation and scale stay reachable from
            // `controls detail displays` and Mod+Shift+C).
            case "displays": return displaysShown ? "displays" : "display"
            default: return ""
        }
    }
    function openDetail(id, slot) {
        const key = slot || slotFor(id)
        if (key === "") return
        navigate(key, [id])
    }
    function openGroup() { navigate("connectivity", ["group"]) }
    function navigate(key, next) {
        wantedRoute = next
        if (expanded === key) syncRoute()
        else expanded = key
    }
    function closeExpansion() {
        wantedRoute = []
        expanded = ""
    }
    // a disclosure's own request (a tap, the expansion's catcher): its
    // default route, or, for the card still out (collapsing), a reversal
    // that keeps whatever it shows.
    function request(key) {
        if (key === "") closeExpansion()
        else if (key === lifted && route.length > 0) navigate(key, route)
        else if (key === "connectivity") openGroup()
        else if (key === "output") openDetail("sound", "output")
        else if (key === "displays") openDetail("displays", "displays")
        else openDetail(key, key)
    }
    function push(view) {
        if (expanded === "") return
        wantedRoute = route.concat([view])
        syncRoute()
    }
    function goBack() {
        if (route.length > 1) {
            wantedRoute = route.slice(0, route.length - 1)
            syncRoute()
        } else closeExpansion()
    }
    // a member opened from the group (["group", "wifi"]) pops to the group;
    // a detail opened alone collapses. Esc/back do this; a tap outside
    // dismisses the whole expansion.


    // the long-press gate (CONTROLS.md "hold any vertical"): a TapHandler on
    // the presentation that only watches (DragThreshold takes a passive
    // grab, so the switch / track / disc inside still gets the press).
    // 450ms stationary opens the detail and consumes the release: the grid
    // goes disabled for a moment, which cancels the press below (Switch and
    // Slider cancel without a write, MouseArea clicks never fire). movement
    // past the drag threshold cancels the hold: sliders and flicks win.
    // controls that grab the press themselves (RoundToggle discs, Switch,
    // Slider tracks) run their own hold (`holdEnabled`, `held()`): it cancels
    // their preview, swallows the release and calls `holdOpen` here.
    // `vertical: "group"` is the cluster chrome: holding it expands the group.
    property bool holdConsumed: false
    function holdOpen(vertical, slot) {
        holdConsumed = true
        if (vertical === "group") openGroup()
        else openDetail(vertical, slot)
        Qt.callLater(() => { controlCenter.holdConsumed = false })
    }
    component Hold: TapHandler {
        id: hold
        required property string vertical
        property string slot: ""
        gesturePolicy: TapHandler.DragThreshold
        longPressThreshold: 0.45
        onLongPressed: controlCenter.holdOpen(hold.vertical, hold.slot)
    }
    readonly property alias expansionLayer: expansion
    // the key whose card is out (open or collapsing), drawn from its slot
    // until it has collapsed back in. another disclosure waits for that
    // (goo.ts liftOnRequest); the same one reverses at once.
    property string lifted: ""
    onExpandedChanged: {
        lifted = Grid.liftOnRequest(lifted, expanded)
        syncRoute()
    }

    readonly property int panelTopGap: Design.Theme.t.space2
    readonly property int tileInset: Design.Theme.t.space4
    // every tile rests at its span: expansion lifts out of the grid instead of
    // growing a tile, so nothing here depends on what's open.
    readonly property var grid: Grid.layoutGrid({
        width: width,
        top: panelTopGap,
        connectivity: 0,
        output: 0,
        battery: 0,
        display: 0,
        sound: 0,
        displays: displaysShown
    })
    // the displays card: only with ≥2 outputs connected (verticals/displays.ts
    // tileShown). it's the grid's last row, so it never moves the tiles above.
    readonly property bool displaysShown: registry.displaysTile
    // the tile left (an output unplugged) with its card out: the slot is
    // gone, so the card moves to the brightness slot, same route.
    // a queued request for another slot stays queued.
    onDisplaysShownChanged: if (!displaysShown && lifted === "displays") {
        if (expanded === "displays") expanded = "display"
        expansion.snapClosed()
    }

    anchors {
        top: true
        bottom: true
        right: true
    }
    // the bar reserves nothing (Bar.qml): keep clear of it explicitly.
    margins.top: topInset

    implicitWidth: Grid.panelWidth(screen.width)

    visible: isOpen
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-control-center"

    exclusiveZone: 0

    // taps land only on the cards, and not at all until the glass shows;
    // everything else on the strip falls through to the windows below.
    // open, the whole strip: a tap outside the card closes it rather than
    // reaching the app below.
    mask: Region {
        item: !snapshot.revealed ? nothing : expansion.active ? expansion : cardsHit
    }
    // keys only while a card is open (Esc/back closes it).
    WlrLayershell.keyboardFocus: !expansion.shown ? WlrKeyboardFocus.None
        : keyboardYield ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive

    Item {
        id: nothing
        width: 0
        height: 0
    }

    // keyboard back pops one level (member → group → slot). a Shortcut
    // runs before the expansion's own Esc handler, which dismisses outright.
    Shortcut {
        sequences: ["Escape", "Back"]
        enabled: expansion.shown
        onActivated: controlCenter.goBack()
    }

    // anchored right, below the bar (topInset) and any reserved strip: its
    // origin on the output is what it lost on each side.
    Primitives.GlassBackdrop {
        id: snapshot
        screen: controlCenter.screen
        mapped: controlCenter.visible
        outputOrigin: Qt.point(controlCenter.screen.width - controlCenter.width, controlCenter.screen.height - controlCenter.height)
    }

    // the five tiles: each one's rect in the grid and the frame whose
    // resolved radii it wears.
    readonly property var tiles: [
        { key: "connectivity", rect: grid.connectivity, frame: connectivityCard },
        { key: "output", rect: grid.output, frame: outputCard },
        { key: "battery", rect: grid.battery, frame: battery.frame },
        { key: "display", rect: grid.display, frame: brightness.frame },
        { key: "sound", rect: grid.sound, frame: soundCard }
    ]
    // the grid's span in the viewport: scrolling and expansion move it (and
    // the glass with it) over the frozen snapshot; the pixels stay put.
    readonly property real glassTop: grid.connectivity.y - flickable.contentY
    readonly property real glassBottom: glassTop + grid.height - Grid.padding - grid.connectivity.y
    // relative to glassTop and the window's left edge. a lifted slot's glass
    // is the expansion card's while it's out: the hole stays.
    readonly property var glassShapes: tiles.filter(tile => !(expansion.active && tile.key === lifted)).map(tile => ({
        x: tile.rect.x,
        y: tile.rect.y - grid.connectivity.y,
        width: tile.rect.width,
        height: tile.rect.height,
        metrics: tile.frame.metrics
    }))

    // the content inside a tile: side insets, then the tile's own rows.
    component Tile: Primitives.Frame {
        required property var rect
        x: rect.x
        y: rect.y
        width: rect.width
        height: rect.height
        material: "glass"
        grouped: true
        tint: "clear"
        backdrop: snapshot.texture
        padding: 0
        // no Behavior: tiles rest at their span; expansion lifts, never grows.
    }

    Item {
        id: stack
        anchors.fill: parent
        // hidden, not invisible, while the snapshot is taken.
        opacity: snapshot.revealed ? 1 : 0

        // one painter for the five outlines, sized to their union plus spill;
        // the window's edge clips whatever has scrolled past it.
        Primitives.LiquidGlass {
            x: -spec.spill
            y: controlCenter.glassTop - spec.spill
            width: parent.width + spec.spill * 2
            height: controlCenter.glassBottom - controlCenter.glassTop + spec.spill * 2
            spec: Design.Theme.t.liquidGlass
            // five separate clear tiles: never join them (docs/MATERIAL.md).
            // merge stays at its default, 0.
            tint: "clear"
            backdrop: snapshot.texture
            shapes: controlCenter.glassShapes
        }

        // the tiles' extent within the viewport: the input region. the gaps
        // between tiles take taps too (a missed tap shouldn't reach the app
        // under the panel); outside the grid falls through.
        Item {
            id: cardsHit
            x: Grid.padding
            y: Math.max(0, controlCenter.glassTop)
            width: parent.width - Grid.padding * 2
            height: Math.max(0, Math.min(parent.height, controlCenter.glassBottom) - y)
        }

        Flickable {
            id: flickable
            anchors.fill: parent
            contentWidth: width
            contentHeight: controlCenter.grid.height
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            // the grid holds still under a card, collapsing too.
            interactive: !expansion.active
            enabled: !controlCenter.holdConsumed

            // ── connectivity · 2×2: two round radios, then status + disclosure
            Tile {
                id: connectivityCard
                rect: controlCenter.grid.connectivity
                radius: 32

                ColumnLayout {
                    id: connectivityContent
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    // two 1×1 cells: the radios centred in each half.
                    RowLayout {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 100
                        spacing: 0

                        Item {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Controls.RoundToggle {
                                anchors.centerIn: parent
                                ink: connectivityCard.ink
                                label: "wi-fi"
                                symbol: "wifi"
                                offSymbol: "wifi.slash"
                                checked: controlCenter.wifiOn
                                pending: controlCenter.wifiPending !== null && controlCenter.wifiPending.op === "setEnabled"
                                onToggled: function(next) { controlCenter.wifiInvoke("power", "setEnabled", next) }
                                holdEnabled: true
                                onHeld: controlCenter.holdOpen("wifi", "")
                            }
                            Hold { vertical: "wifi" }
                        }

                        Item {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Controls.RoundToggle {
                                anchors.centerIn: parent
                                ink: connectivityCard.ink
                                label: "bluetooth"
                                symbol: "bluetooth"
                                offSymbol: "bluetooth.slash"
                                readonly property var face: controlCenter.registry.face("bluetooth")
                                readonly property var pend: controlCenter.registry.pendingFor("bluetooth")
                                checked: face !== null && face.on === true
                                pending: pend !== null && pend.op === "setEnabled"
                                onToggled: function(next) { controlCenter.registry.invoke("bluetooth", "setEnabled", next) }
                                holdEnabled: true
                                onHeld: controlCenter.holdOpen("bluetooth", "")
                            }
                            Hold { vertical: "bluetooth" }
                        }
                    }

                    // status + disclosure: the tile's lower half. tapping it
                    // lifts the group card (both members) over the grid.
                    Controls.Accordion {
                        id: connectivityDetail
                        Layout.fillWidth: true
                        ink: connectivityCard.ink
                        outer: Object.assign({}, connectivityCard.metrics, { padding: controlCenter.tileInset })
                        stacked: true
                        rowHeight: 76
                        title: controlCenter.wifiTitle
                        readonly property var btFace: controlCenter.registry.face("bluetooth")
                        readonly property var btPend: controlCenter.registry.pendingFor("bluetooth")
                        detail: btFace === null ? "bluetooth…"
                            : btPend !== null && btPend.op === "setEnabled" ? "bluetooth…"
                            : btFace.on ? (btFace.summary === "on" ? "bluetooth on" : btFace.summary) : "bluetooth off"
                        // the cluster discloses all members, even with radios off.
                        expanded: controlCenter.expanded === "connectivity"
                        onToggled: function(next) { if (next) controlCenter.openGroup(); else controlCenter.closeExpansion() }
                    }
                }
                // the cluster's status strip is group chrome: hold expands the group.
                // (group chrome: the strip's own hold, inside its bounds.)
                Item {
                    x: connectivityContent.x + connectivityDetail.x
                    y: connectivityContent.y + connectivityDetail.y
                    width: connectivityDetail.width
                    height: connectivityDetail.height
                    Hold { vertical: "group" }
                }
            }

            // ── output · 2×1 pill: current sink; opens the sink list over the grid
            Tile {
                id: outputCard
                rect: controlCenter.grid.output
                radius: 44

                ColumnLayout {
                    id: outputContent
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    Controls.Accordion {
                        id: outputDetail
                        Layout.fillWidth: true
                        ink: outputCard.ink
                        outer: Object.assign({}, outputCard.metrics, { padding: controlCenter.tileInset })
                        stacked: true
                        rowHeight: 88
                        symbol: "airplay.audio"
                        title: "output"
                        readonly property var soundState: controlCenter.registry.stateOf("sound")
                        detail: {
                            const st = soundState
                            const k = st ? st.sinks.find(x => x.id === st.current) : undefined
                            return k ? k.label : "none"
                        }
                        expanded: controlCenter.expanded === "output"
                        onToggled: function(next) { if (next) controlCenter.openDetail("sound", "output"); else controlCenter.closeExpansion() }
                    }
                }
                Hold { vertical: "sound"; slot: "output" }
            }

            // ── battery · 2×1 pill: % and power mode; opens the modes over the grid
            BatteryModule {
                id: battery
                x: controlCenter.grid.battery.x
                y: controlCenter.grid.battery.y
                width: controlCenter.grid.battery.width
                height: controlCenter.grid.battery.height
                frame.tint: "clear"
                frame.backdrop: snapshot.texture
                expanded: controlCenter.expanded === "battery"
                driver: controlCenter.realDrivers
                supplied: controlCenter.registry.stateOf("battery")
                onToggled: function(next) { if (next) controlCenter.openDetail("battery", "battery"); else controlCenter.closeExpansion() }
                Hold { vertical: "battery" }
                // the registry reads one screen's module: a card shown here
                // keeps that one's reads live (verticals/BatteryProvider.qml).
                onShownChanged: if (controlCenter.realDrivers) controlCenter.registry.hold("battery", "card:" + controlCenter.holdKey, shown)
            }

            // ── display · 4×1 slider card
            BrightnessModule {
                id: brightness
                x: controlCenter.grid.display.x
                y: controlCenter.grid.display.y
                width: controlCenter.grid.display.width
                height: controlCenter.grid.display.height
                frame.tint: "clear"
                frame.backdrop: snapshot.texture
                registry: controlCenter.registry
                open: controlCenter.isOpen
                driver: controlCenter.registry.supplied === null
                holdEnabled: true
                onHeld: controlCenter.holdOpen("display", "display")
                onDisclosed: controlCenter.openDetail("display", "display")
                Hold { vertical: "display" }
            }

            // ── displays · 4×1 card, only with ≥2 outputs: symbol, title,
            // summary ("2 displays · built-in off"), a swap button. the grid
            // painter batches five shapes, so this card draws its own glass.
            // tap the title: detail; tap swap: move to the other side (the
            // last-output guard and the revert prompt apply); hold: detail.
            Tile {
                id: displaysCard
                visible: controlCenter.displaysShown && controlCenter.grid.displays !== null
                rect: controlCenter.grid.displays ?? ({ x: 0, y: 0, width: 0, height: 0 })
                radius: 28
                // its own glass (the painter batches five shapes), dropped
                // while its card is out, as glassShapes drops a lifted
                // tile's: no second lens under the card or in its sprite.
                grouped: expansion.active && controlCenter.lifted === "displays"
                Hold { vertical: "displays"; slot: "displays" }

                readonly property var face: controlCenter.registry.face("displays")
                readonly property var pend: controlCenter.registry.pendingFor("displays")
                // a swap that turns the built-in off asks first (the same
                // question as the detail card's switch); one back on doesn't.
                property var asking: null
                onVisibleChanged: if (!visible) asking = null
                Connections {
                    target: controlCenter
                    function onIsOpenChanged() { if (!controlCenter.isOpen) displaysCard.asking = null }
                }

                RowLayout {
                    visible: displaysCard.asking === null
                    anchors.fill: parent
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: Design.Theme.t.space2

                    Controls.CardHeader {
                        id: displaysHeader
                        Layout.fillWidth: true
                        ink: displaysCard.ink
                        rowHeight: 44
                        symbol: displaysCard.face ? displaysCard.face.symbol : "display.2"
                        title: "displays"
                        readonly property string fault: controlCenter.gridText("displays")
                        detail: fault !== "" ? fault
                            : displaysCard.pend !== null ? "…"
                            : displaysCard.face ? displaysCard.face.summary : ""
                    }

                    Controls.RoundToggle {
                        id: displaysSwap
                        Layout.preferredWidth: 56
                        Layout.preferredHeight: 56
                        ink: displaysCard.ink
                        label: "swap displays"
                        symbol: "arrow.left.arrow.right"
                        checked: false
                        pending: displaysCard.pend !== null && displaysCard.pend.op === "swap"
                        onToggled: function(next) {
                            const q = controlCenter.registry.displaysSwapConfirm
                            if (q) displaysCard.asking = q
                            else controlCenter.gridInvoke("displays", "swap", null)
                        }
                        holdEnabled: true
                        onHeld: controlCenter.holdOpen("displays", "displays")
                    }
                }
                // the question: title (and how to undo) left, Cancel and a
                // red "Turn off" right; above the tap-to-detail area.
                RowLayout {
                    visible: displaysCard.asking !== null
                    z: 1
                    anchors.fill: parent
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: Design.Theme.t.space2
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 0
                        Primitives.T {
                            ink: displaysCard.ink
                            text: displaysCard.asking ? displaysCard.asking.title : ""
                            size: "headline"
                            elide: Text.ElideRight
                            Layout.fillWidth: true
                        }
                        Primitives.T {
                            visible: text !== ""
                            ink: displaysCard.ink
                            text: displaysCard.asking ? displaysCard.asking.detail : ""
                            size: "footnote"
                            tone: "muted"
                            elide: Text.ElideRight
                            Layout.fillWidth: true
                        }
                    }
                    Repeater {
                        model: [{ label: "Cancel", red: false }, { label: displaysCard.asking ? displaysCard.asking.action : "", red: true }]
                        Rectangle {
                            id: askButton
                            required property var modelData
                            Layout.preferredWidth: 84
                            Layout.preferredHeight: 36
                            radius: 18
                            color: modelData.red ? (askArea.pressed ? "#D70015" : "#FF453A") : askArea.pressed ? displaysCard.ink.pressed : displaysCard.ink.well
                            border.width: modelData.red ? 0 : 1
                            border.color: displaysCard.ink.line
                            Accessible.role: Accessible.Button
                            Accessible.name: modelData.label
                            Primitives.T {
                                anchors.centerIn: parent
                                ink: displaysCard.ink
                                text: askButton.modelData.label
                                size: "body"
                                color: askButton.modelData.red ? "#FFFFFF" : displaysCard.ink.fg
                            }
                            MouseArea {
                                id: askArea
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    displaysCard.asking = null
                                    if (askButton.modelData.red) controlCenter.gridInvoke("displays", "swap", null)
                                }
                            }
                        }
                    }
                }
                MouseArea {
                    z: -1
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: controlCenter.openDetail("displays", "displays")
                }
            }

            // ── sound · 4×1 slider card: % and on/off switch in a 44px
            // header, a 44px track below.
            Tile {
                id: soundCard
                rect: controlCenter.grid.sound
                // a rounded card like display's, not a pill (refs/12).
                radius: 28
                Hold { vertical: "sound"; slot: "sound" }

                ColumnLayout {
                    anchors.fill: parent
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    Controls.CardHeader {
                        id: soundHeader
                        ink: soundCard.ink
                        rowHeight: 44
                        // the sound vertical's readback (verticals/sound.ts
                        // publish clamps 0..100): no Pipewire reads or
                        // writes here, so supplied providers stay the only driver.
                        readonly property var st: controlCenter.registry.stateOf("sound")
                        readonly property var pend: controlCenter.registry.pendingFor("sound")
                        readonly property bool bound: st !== null && st.bound
                        readonly property real level: bound ? Math.max(0, Math.min(100, st.volume)) / 100 : 0
                        readonly property bool muted: bound && st.muted
                        symbol: muted || !bound ? "speaker.slash.fill" : "speaker.wave.3.fill"
                        symbolValue: level
                        title: "sound"
                        readonly property string fault: controlCenter.gridText("sound")
                        detail: fault !== "" ? fault : muted ? "muted" : ""

                        Primitives.T {
                            ink: soundCard.ink
                            text: soundHeader.bound ? Math.round(soundHeader.level * 100) + "%" : "…"
                            numeric: true
                            size: "footnote"
                            tone: "muted"
                        }

                        Controls.Switch {
                            id: soundSwitch
                            ink: soundCard.ink
                            checked: soundHeader.bound && !soundHeader.muted
                            disabled: !soundHeader.bound || (soundHeader.pend !== null && soundHeader.pend.op === "setMuted")
                            holdEnabled: true
                            onHeld: controlCenter.holdOpen("sound", "sound")
                            onToggled: function(next) { controlCenter.gridInvoke("sound", "setMuted", !next) }
                        }

                        // the disclosure: a ≥44px target; the header around
                        // the switch opens the detail on a short tap too.
                        Item {
                            id: soundChevron
                            Layout.preferredWidth: 44
                            Layout.preferredHeight: 44
                            Symbols.Symbol {
                                anchors.centerIn: parent
                                width: 14; height: 14
                                name: "chevron.right"
                                pointSize: 11
                                color: soundCard.ink.muted
                            }
                        }
                    }

                    Controls.Slider {
                        ink: soundCard.ink
                        Layout.fillWidth: true
                        Layout.preferredHeight: 44
                        value: soundHeader.level
                        enabled: soundHeader.bound
                        holdEnabled: true
                        onHeld: controlCenter.holdOpen("sound", "sound")
                        onChangeEnd: function(val) {
                            const c = controlCenter.registry.rangeCall("sound", "volume", val)
                            if (c) controlCenter.setVolume(c)
                        }
                    }
                }
                // the header's non-switch area: a short tap opens the detail.
                // under the header's children, so the switch keeps its taps.
                MouseArea {
                    z: -1
                    x: controlCenter.tileInset
                    width: parent.width - controlCenter.tileInset * 2
                    height: 44
                    cursorShape: Qt.PointingHandCursor
                    onClicked: controlCenter.openDetail("sound", "sound")
                }
                // the header's disclosure span for the expansion's catcher:
                // title and percent, up to the switch (never the switch).
                Item {
                    id: soundDisclosure
                    x: controlCenter.tileInset
                    width: Math.max(0, soundHeader.x + soundSwitch.parent.x + soundSwitch.x - Design.Theme.t.space2)
                    height: 44
                }
            }
        }

    }

    // ── the one expansion: lifts out of its slot, over the grid.
    Controlcenter.ExpansionLayer {
        id: expansion
        anchors.fill: parent
        opacity: stack.opacity
        shown: Grid.expansionShown(controlCenter.isOpen, controlCenter.lifted, controlCenter.expanded)
        backdrop: snapshot.texture
        // levels 1-2 it refracts, live while it moves: a sibling below this
        // layer, so the capture never holds the card.
        grid: stack
        readonly property var slot: controlCenter.lifted === "" ? null : controlCenter.slotOf(controlCenter.lifted)
        source: slot === null ? null : {
            x: slot.rect.x,
            y: slot.rect.y - flickable.contentY,
            width: slot.rect.width,
            height: slot.rect.height
        }
        sourceItem: slot === null ? null : slot.item
        sourceRadius: slot === null ? 32 : slot.radius
        radius: 32
        // the panel's usable rect: inside the outer padding.
        panel: ({
            x: Grid.padding,
            y: controlCenter.panelTopGap,
            width: width - Grid.padding * 2,
            height: height - controlCenter.panelTopGap - Grid.padding
        })
        // detail cards and the group want the panel's width.
        preferredWidth: width - Grid.padding * 2
        content: expansionContent
        // Esc/back pop one level (the Shortcut above usually wins).
        onDismissed: controlCenter.goBack()
        // a tap outside the card: on another exposed disclosure it queues
        // that one, on the source's own it toggles (collapsing: reverses);
        // anywhere else it closes (goo.ts catcherTap).
        wanted: controlCenter.expanded
        sourceKey: controlCenter.lifted
        disclosures: [
            { key: "connectivity", item: connectivityDetail.disabled ? null : connectivityDetail },
            { key: "output", item: outputDetail },
            { key: "battery", item: battery.trigger },
            { key: "display", item: brightness.header },
            { key: "sound", item: soundDisclosure },
            { key: "sound", item: soundChevron },
            { key: "displays", item: controlCenter.displaysShown ? displaysHeader : null }
        ]
        onRequested: function(key) { controlCenter.request(key) }
        onClosed: controlCenter.lifted = Grid.liftOnClosed(controlCenter.expanded)
    }

    // the expansion's rows nest in the card's resolved corners.
    readonly property var rowOuter: Object.assign({ topLeft: 32, topRight: 32, bottomRight: 32, bottomLeft: 32, border: 0 }, expansion.metrics ?? {}, { padding: tileInset })
    // where a lifted slot sits and what it draws.
    function slotOf(key) {
        switch (key) {
            case "connectivity": return { rect: grid.connectivity, item: connectivityCard, radius: 32 }
            case "output": return { rect: grid.output, item: outputCard, radius: 44 }
            case "battery": return { rect: grid.battery, item: battery, radius: 44 }
            case "display": return { rect: grid.display, item: brightness, radius: 28 }
            case "sound": return { rect: grid.sound, item: soundCard, radius: 28 }
            case "displays": return grid.displays ? { rect: grid.displays, item: displaysCard, radius: 28 } : null
            default: return null
        }
    }

    // ── expansion contents (ExpansionLayer's `content`): the group card or
    // the route's detail card, laid out once at the card's open width. back
    // pops the route; popping the last collapses into the slot.
    readonly property var groupMembers: ["wifi", "bluetooth"]
    Component {
        id: expansionContent
        Item {
            implicitHeight: page.item ? page.item.implicitHeight : 0
            // a Loader sizes its item to itself: the inset lives here.
            Loader {
                id: page
                x: controlCenter.tileInset
                width: parent.width - controlCenter.tileInset * 2
                sourceComponent: controlCenter.shownView === "group" ? groupCard : controlCenter.shownView !== "" ? detailCard : null
            }
        }
    }

    Component {
        id: detailCard
        Controls.DetailCard {
            registry: controlCenter.registry
            vertical: controlCenter.shownView
            holdKey: controlCenter.holdKey
            // discovery only while it's the card shown, not collapsing or
            // waiting for another slot's card.
            live: expansion.shown
            ink: expansion.ink
            outer: controlCenter.rowOuter
            // the settings window is a later slice: no footer yet.
            openSettings: null
            // the brightness card leads on to every output's orientation,
            // scale and mode, the same card the displays tile opens.
            more: vertical === "display" ? { label: "Displays", symbol: "chevron.right" } : null
            onMoreSelected: controlCenter.push("displays")
            onBack: controlCenter.goBack()
        }
    }

    // the connectivity group open (refs/10): back row, then one large cell
    // per member, glyph disc above title and summary; the disc toggles, the
    // cell drills into the member's detail card.
    Component {
        id: groupCard
        ColumnLayout {
            spacing: 0

            RowLayout {
                Layout.fillWidth: true
                Layout.preferredHeight: 56
                spacing: Design.Theme.t.space2
                Item {
                    Layout.preferredWidth: 44
                    Layout.preferredHeight: 44
                    Layout.leftMargin: -Design.Theme.t.space2
                    Accessible.role: Accessible.Button
                    Accessible.name: "back"
                    Rectangle {
                        anchors.centerIn: parent
                        width: 36; height: 36; radius: 18
                        color: groupBack.pressed ? expansion.ink.pressed : groupBack.containsMouse ? expansion.ink.hover : "transparent"
                    }
                    Symbols.Symbol {
                        anchors.centerIn: parent
                        width: 20; height: 20
                        name: "chevron.left"
                        pointSize: 15
                        color: expansion.ink.fg
                    }
                    MouseArea {
                        id: groupBack
                        anchors.fill: parent
                        hoverEnabled: true
                        onClicked: controlCenter.goBack()
                    }
                }
                Primitives.T {
                    ink: expansion.ink
                    text: "Connectivity"
                    size: "title"
                    Layout.fillWidth: true
                }
            }

            GridLayout {
                Layout.fillWidth: true
                Layout.bottomMargin: Design.Theme.t.space4
                columns: 2
                columnSpacing: Grid.gap
                rowSpacing: Grid.gap

                Repeater {
                    model: controlCenter.groupMembers
                    Item {
                        id: cell
                        required property string modelData
                        readonly property var face: controlCenter.registry.face(modelData)
                        readonly property var pend: controlCenter.registry.pendingFor(modelData)
                        readonly property var avail: controlCenter.registry.avail[modelData] ?? { status: "loading" }
                        Layout.fillWidth: true
                        Layout.preferredHeight: 156
                        Accessible.role: Accessible.Button
                        Accessible.name: controlCenter.registry.titleOf(modelData)

                        Rectangle {
                            anchors.fill: parent
                            radius: 28
                            color: cellArea.pressed ? expansion.ink.pressed : expansion.ink.well
                            border.width: 1
                            border.color: expansion.ink.line
                        }
                        // the whole cell drills in; the disc above it toggles.
                        MouseArea {
                            id: cellArea
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: controlCenter.push(cell.modelData)
                        }
                        Controls.RoundToggle {
                            x: 16; y: 16
                            width: 56; height: 56
                            ink: expansion.ink
                            label: controlCenter.registry.titleOf(cell.modelData)
                            symbol: cell.modelData
                            offSymbol: cell.modelData + ".slash"
                            checked: cell.face !== null && cell.face.on === true
                            pending: cell.pend !== null && cell.pend.op === "setEnabled"
                            enabled: cell.face !== null
                            onToggled: function(next) { controlCenter.registry.invoke(cell.modelData, "setEnabled", next) }
                            // the disc grabs its own press: hold drills in, no toggle.
                            holdEnabled: true
                            onHeld: controlCenter.push(cell.modelData)
                        }
                        Column {
                            x: 16
                            anchors.bottom: parent.bottom
                            anchors.bottomMargin: 16
                            width: parent.width - 32
                            Primitives.T {
                                ink: expansion.ink
                                text: controlCenter.registry.titleOf(cell.modelData)
                                size: "headline"
                                width: parent.width
                                elide: Text.ElideRight
                            }
                            Row {
                                spacing: 4
                                width: parent.width
                                Primitives.T {
                                    ink: expansion.ink
                                    text: cell.face !== null ? cell.face.summary
                                        : cell.avail.status === "unavailable" ? "unavailable" : "…"
                                    size: "footnote"
                                    tone: "muted"
                                    elide: Text.ElideRight
                                    width: Math.min(implicitWidth, parent.width - 20)
                                }
                                Symbols.Symbol {
                                    width: 14; height: 14
                                    anchors.verticalCenter: parent.verticalCenter
                                    name: "chevron.right"
                                    pointSize: 10
                                    color: expansion.ink.muted
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // the real modules the registry's providers read (verticals/Registry.qml
    // attach). with supplied providers (fixtures, stubs) no bluetooth module
    // exists and brightness runs no driver: nothing reaches real hardware.
    readonly property bool realDrivers: registry.supplied === null
    Loader {
        id: bluetoothLoader
        active: controlCenter.realDrivers
        sourceComponent: BluetoothModule {}
        onItemChanged: if (item) controlCenter.registry.attach("bluetooth", item)
    }
    Component.onCompleted: {
        if (realDrivers) registry.attach("display", brightness)
        if (realDrivers) registry.attach("battery", battery)
    }
    Component.onDestruction: {
        if (bluetoothLoader.item) registry.detach("bluetooth", bluetoothLoader.item)
        registry.detach("display", brightness)
        registry.detach("battery", battery)
        registry.hold("battery", "card:" + holdKey, false)
    }
}
