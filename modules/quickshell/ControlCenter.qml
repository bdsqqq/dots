// ControlCenter.qml
// the control center: a right-aligned grid of clear glass tiles over a
// snapshot of the output taken as the window maps (primitives/GlassBackdrop.qml).
// four 88px columns, 12px gaps, 16px padding (420). controlcenter/layout.json
// says what sits where (controlcenter/grid.ts layoutPanel packs it): a 2×2
// connectivity tile (wi-fi and bluetooth radios, status), 2×1 pills
// (battery; output, not placed by default) and 4×1 display and sound slider cards have their own qml
// here; any other slot draws through controlcenter/Slot.qml, and one whose
// vertical isn't built isn't drawn. narrow screens get two columns. see
// docs/MATERIAL.md, "control center · 1280×800 landscape".
//
// the tiles stay separate lenses: merge 0 is a plain minimum, so each 12px gap
// stays open (shadow, no face or rim; primitives/glass.ts), and no slab joins
// them. one painter per five outlines draws behind the scrolling grid; the
// window takes taps only over the tiles. tiles rest at their span and never
// grow: a disclosure (connectivity's list, the output and battery pills)
// opens one expansion above the grid (controlcenter/ExpansionLayer.qml,
// docs/CONTROLS.md "place it"); the slot stays put and nothing reflows.
//
// a pull from the edge's right quarter (EdgeStrips.qml, Bar.qml) brings it down
// from the top bezel, or from under the bar, whole and 1:1; a drag up takes it
// back. opened or closed by a tap it moves the last bit only and clears up as it
// does; by a key or `qs ipc call control-center` it is there, or gone, at once
// (primitives/Slide.qml `near`, `keyed`).
//
// a drag moves the top layer under the finger, never one below it: with a card
// open that is the card, from anywhere on this window, and the panel holds
// still. dragged off, the card goes back into its tile; `grip` is settled as the
// finger lands. it wins over a press on whatever is under it, but not over a
// slider being set, a hold that opened a card, or a list that scrolls: a card or
// a grid too tall for its place scrolls, and such a card is dragged by its header. a tap outside or Escape closes
// the top card first; what a row in a card opens is another card, over it
// (controlcenter/Pages.qml).
//
// @prop isOpen - controlled by the shell
// @prop keyed - a key or IPC asked for the last change of `isOpen`
// @prop slide - read-only: its primitives/Slide.qml, for the edge to pull
// @prop mapped - read-only: open, or playing its exit
// @prop following, ended() - a downward swipe from the edge lisgd watches, on the
//   open panel (primitives/EdgePull.qml): nothing comes of it here
// @signal closeRequested - dragged up, a tap outside, or Escape
// @prop holes - what others take on this output (primitives/Cover.qml)
// @signal unmapped - the window left the screen (the shell's settle waits for it)
// @fn forceUnmap() - unmap a closing panel now (the shell's settle watchdog)

import Quickshell
import Quickshell.Wayland
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "controlcenter" as Controlcenter
import "controlcenter/GridLogic.js" as Grid
import "design" as Design
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic
import "symbols" as Symbols

PanelWindow {
    id: controlCenter

    // PanelWindow already has `screen`; redeclaring it as a var shadowed the
    // window's own, so the snapshot could sample another output.
    required screen
    property bool isOpen: false
    property bool keyed: false
    // px to keep clear at the top: the bar's height while it shows, else 0.
    property real topInset: 0
    // the bar on this output (Bar.qml), or null.
    property var bar: null
    property var holes: []
    // a fullscreen window may be under it (NiriState clearOn).
    property bool overFullscreen: false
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
        // nor before layout.json's first read says where tiles are.
        if (!isOpen || layoutFile.revision === 0 || r.seq <= consumedSeq) return
        consumedSeq = r.seq
        // a cancelled one: the panel left, or is leaving, with its card.
        if (r.id === "") return
        if (ownsDetail(r)) openDetail(r.id)
        else closeExpansion()
    }
    onDetailRequestChanged: consumeDetail()
    onPanelGridChanged: consumeDetail()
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
    onIsOpenChanged: if (isOpen) consumeDetail()
    signal closeRequested()
    signal unmapped()
    signal ended()
    readonly property alias slide: motion
    readonly property alias mapped: motion.mapped
    readonly property alias following: watch.following
    function forceUnmap() { motion.forceUnmap() }
    Primitives.Slide {
        id: motion
        isOpen: controlCenter.isOpen
        revealed: snapshot.revealed
        // down to the lowest thing drawn, its shadow included: at 0 all of it
        // is past the bezel.
        lead: Design.Theme.t.liquidGlass.spill
        travel: Math.max(controlCenter.restBottom, expansion.cardRect ? expansion.cardRect.y + expansion.cardRect.height : 0) + lead
        blank: travel - Math.max(Math.min(controlCenter.screen.height - inset.position, controlCenter.glassBottom), expansion.cardRect ? expansion.cardRect.y + expansion.cardRect.height : 0)
        size: travel - lead - controlCenter.panelTopGap
        openFrom: Logic.edgeOpenFrom(travel)
        closeFrom: 1 - Logic.edgeOpenFrom(travel)
        onOpening: controlCenter.keepClear(true)
        onPullChanged: controlCenter.keepClear(false)
        onHeldChanged: controlCenter.keepClear(false)
        near: Design.Theme.t.layerNear
        keyed: controlCenter.keyed || controlCenter.escaping
        back: Design.Theme.t.layerBack
        onUnmapped: {
            controlCenter.forget()
            controlCenter.unmapped()
        }
        onCloseRequested: controlCenter.closeRequested()
        onLost: fingers.retire()
        onUsableChanged: if (!usable) controlCenter.letGo()
    }
    // the mask stops new touches; one that is down stays with the window, so a
    // press or hold under it ends here and sets nothing. a slider goes back to
    // the value that stands. a release before this already submitted its change.
    function letGo() {
        for (const card of pages.layers) card.sheet.yieldSwipe()
        // disabled, qt takes its grabs; at once enabled again, or its buttons
        // would leave dimmed.
        whole.enabled = false
        whole.enabled = true
        outsideTap.on = ""
    }
    // lisgd's edge is deeper than the strip: this watches the rest of it for
    // its swipes, which move nothing. only in the strip's quarter.
    Primitives.EdgePull {
        id: watch
        zone: "topRight"
        by: "controls"
        top: true
        from: controlCenter.width - Logic.edgeQuarter(controlCenter.screen.width)
        reach: Logic.lisgdEdge / snapshot.pixelRatio
        showing: motion.mapped
        opened: true
        onEnded: controlCenter.ended()
    }
    // what a showing leaves behind goes once nothing of it is on screen; the
    // card with it, outright: there is no collapse to see.
    function forget() {
        wifiSeenFailure = wifiFailure ? wifiFailure.id : wifiSeenFailure
        wifiNote = null
        gridNote = null
        gridMine = ({})
        expanded = ""
        wantedRoute = []
        expansion.snapClosed()
        route = []
    }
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
    // a refusal says so in the card's header for a few seconds.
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
    // sound.ts replaces the pending volume on every release, including the OSD's.
    function setVolume(call) { gridInvoke("sound", call.op, call.input) }

    // the rows the list shows: the six strongest. a failure on any other row
    // (gone, or pushed down by signal) shows on the title instead. none while
    // the list is closed: signal readings would rebuild hidden rows and draw.
    readonly property var wifiShown: mapped && lifted === "connectivity" ? wifiNetworks.slice(0, 6) : []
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

    // the panel's own holds (holdShown).
    readonly property string holdKey: "controlcenter-" + (screen ? screen.name : "")
    // a card listing rows holds its vertical's discovery (wi-fi's scanner) under
    // a key of its own: one on its way out may go after the next one came. it
    // reads no property, so as a binding it is worked out once.
    function newHoldKey(): string { return "controlcenter-" + Math.random().toString(36).slice(2) }

    // the one open expansion, by tile (grid.ts PanelTile.key): "" |
    // "connectivity" | "output" | "battery" | "display" | "sound" |
    // "slot:<layout key>" | "unplaced" (a detail no tile shows). a tap
    // outside the card, Esc or the panel closing clears it.
    property string expanded: ""
    // what the card should show, then what to open over it: ["group"],
    // ["group", "wifi"], ["sound"]… and what it shows now (`route`, one view).
    // they differ while another slot's card, or this one with another view,
    // still collapses, or the card is closing (wanted [], route kept). a view
    // opened from inside a card is a card over it (`pages`), never this one
    // changed.
    property var wantedRoute: []
    property var route: []
    readonly property string shownView: route.length > 0 ? route[0] : ""
    // the top card's.
    readonly property string topView: pages.topmost !== "" ? pages.topmost : shownView
    readonly property bool asWanted: wantedRoute.length === 0 || shownView === wantedRoute[0]
    // the displayed route follows the wanted one once its slot is the one out.
    function syncRoute() {
        if (expanded === "" || expanded !== lifted || wantedRoute.length === 0) return
        if (route.length > 0 && !asWanted) return
        route = [wantedRoute[0]]
        const over = wantedRoute.slice(1)
        if (over.length > 0) Qt.callLater(() => { for (const view of over) controlCenter.push(view) })
    }
    onLiftedChanged: {
        if (lifted !== "") return syncRoute()
        pages.clear()
        route = []
    }
    // which slot lifts for a vertical's detail.
    function slotFor(id) {
        return Grid.detailTile(panelGrid, id, expanded)
    }
    // the last detail asked for: a hosted one is scrolled to (controls/Guests.qml).
    property var asked: null
    function openDetail(id, slot) {
        // a member of the group that is open: over it.
        if (expanded === "connectivity" && expansion.shown && shownView === "group" && groupMembers.includes(id)) {
            if (pages.topmost === id) return
            pages.close(0)
            push(id)
            return
        }
        asked = { id: id }
        const key = slot || slotFor(id) || Grid.unplacedKey
        navigate(key, [Grid.detailView(panelGrid, key, id)])
    }
    function openGroup() { navigate("connectivity", ["group"]) }
    // the request that stands: a tap outside that began before it changed is no answer to it.
    readonly property string standing: [isOpen, expanded, wantedRoute.join(), pages.topmost, pages.next].join(" ")
    // a hold that opened a card or a page still has its finger down: that one
    // drags nothing too. what it had pressed lets go as its layer is covered
    // (`flickable`, ExpansionLayer `covered`).
    function settle() {
        motion.yieldSwipe()
        for (const card of pages.layers) card.sheet.yieldSwipe()
    }
    function navigate(key, next) {
        settle()
        pages.close(0)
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
        else if (key === "display") openDetail("displays", "display")
        else {
            const tile = Grid.tileOfKey(panelGrid, key)
            if (tile) openDetail(tile.id, key)
        }
    }
    // a row or cell of the top card opens `view` as a card over it.
    function push(view) {
        if (!expansion.shown) return
        settle()
        pages.push(view)
    }
    // one layer: the back chevron, Esc, a tap beside the top card.
    function goBack() {
        if (!pages.pop()) closeExpansion()
    }

    // holding (CONTROLS.md "hold any vertical"): 450ms stationary opens the
    // detail and the release does nothing. every control times its own hold
    // (`holdEnabled`, `held()`; controls/HoldArea.qml says why); `gridArea`
    // under them all takes the rest.
    readonly property alias expansionLayer: expansion
    readonly property alias cards: pages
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
    readonly property var panelGrid: Grid.layoutPanel({
        width: panelWidth,
        top: panelTopGap,
        // nothing until the first read: its stand-in would flash.
        slots: layoutFile.revision > 0 ? layoutFile.layout.slots : [],
        built: registry.ids
    })
    // the rects of the tiles with their own qml; an unplaced one is hidden.
    readonly property var grid: ({
        connectivity: ownRect("connectivity"),
        output: ownRect("output"),
        battery: ownRect("battery"),
        display: ownRect("display"),
        sound: ownRect("sound"),
        height: panelGrid.height
    })
    function ownRect(key) {
        const tile = panelGrid.own[key]
        return tile ? tile.rect : { x: 0, y: 0, width: 0, height: 0 }
    }
    Controlcenter.LayoutFile {
        id: layoutFile
        // an edit waits for the card to collapse, the flick to end and every
        // finger to lift: a swap rebinds the tile a drag is on. closed, there
        // is nothing to wait for.
        holding: controlCenter.mapped && (expansion.active || flickable.moving || motion.swipe.fingers > 0)
    }

    // providers read (a status stream, a sensor) only while something here
    // shows them: held by id, whichever tiles they're on.
    readonly property var shownIds: {
        const out = []
        for (const view of [shownView].concat(pages.views))
            for (const id of Grid.shownVerticals(panelGrid, mapped, view)) if (out.indexOf(id) < 0) out.push(id)
        return out
    }
    property var heldIds: []
    // the screen can be gone by the release.
    property string heldKey: ""
    onShownIdsChanged: holdShown(shownIds)
    function holdShown(ids) {
        if (heldIds.length === 0) heldKey = "card:" + holdKey
        for (const id of heldIds) if (ids.indexOf(id) < 0) registry.hold(id, heldKey, false)
        for (const id of ids) if (heldIds.indexOf(id) < 0) registry.hold(id, heldKey, true)
        heldIds = ids
    }

    anchors {
        top: true
        bottom: true
        right: true
    }
    // the bar reserves nothing (Bar.qml), so the window goes on under it and what
    // it draws keeps clear, moving over as the bar comes or goes. not from under
    // a finger: until that lifts it stays, a pulled one where the pull has it.
    Primitives.Fluid { id: inset }
    onTopInsetChanged: keepClear(false)
    readonly property bool pressed: motion.swipe.fingers > 0
    onPressedChanged: keepClear(false)
    function keepClear(fresh) {
        const pulled = motion.pull !== null && motion.puller !== null
        if (!pulled && (motion.held || pressed)) {
            if (inset.active) inset.snap(inset.position)
            return
        }
        const top = pulled ? motion.puller.bezel + motion.lead : topInset
        if (fresh || !mapped) inset.snap(top)
        else if (top !== inset.target) inset.to(top)
    }
    // a bar that mapped over the panel fades it (Bar.qml `over`); one below it
    // leaves that to the panel.
    property bool beneath: false
    onMappedChanged: beneath = false
    Connections {
        target: controlCenter.bar
        function onMappedChanged() { controlCenter.beneath = controlCenter.mapped }
    }

    readonly property real panelWidth: Grid.panelWidth(screen.width)
    // how far fingers taking turns, five times across this screen, stretch a card
    // (primitives/material.ts), and the window's room beside the panel for one there.
    readonly property real roam: Math.ceil(Logic.stretchOf(5 * Math.max(screen.width, screen.height), Infinity))
    readonly property real room: Math.min(roam + Design.Theme.t.liquidGlass.spill, screen.width - panelWidth)
    implicitWidth: panelWidth + room
    // the panel's own part of the window.
    readonly property alias ground: ground
    Item {
        id: ground
        x: controlCenter.room
        width: controlCenter.panelWidth
        height: controlCenter.height
    }

    visible: mapped
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-control-center"

    exclusiveZone: 0

    // all of the panel's part: a tap outside the tiles closes rather than reaching the
    // app below. nothing under a pulling finger, before the glass shows,
    // while it leaves, or once a finger has dragged it out of sight.
    mask: Primitives.Cover {
        item: motion.takes ? stage : nothing
        holes: controlCenter.holes
        origin: Qt.point(controlCenter.screen.width - controlCenter.width, 0)
    }
    // Esc/back closes a card, then the panel.
    WlrLayershell.keyboardFocus: !motion.takes ? WlrKeyboardFocus.None
        : keyboardYield ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive

    // the rest of the output, for a tap outside: all of it, less the panel's
    // window and what others take, so also what the bar's height keeps clear
    // while the bar is still on its way there. its own window, so the panel's
    // stays as small as the panel; a layer down, under everything else of the
    // shell's. niri draws a fullscreen window over that layer, so there it comes
    // up, over the notices: `holes` keeps their touches theirs.
    PanelWindow {
        id: outside
        screen: controlCenter.screen
        anchors {
            top: true
            bottom: true
            left: true
            right: true
        }
        exclusionMode: ExclusionMode.Ignore
        visible: motion.takes
        color: "transparent"
        WlrLayershell.layer: controlCenter.overFullscreen ? WlrLayer.Overlay : WlrLayer.Top
        WlrLayershell.namespace: "quickshell-outside"
        WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
        mask: Primitives.Cover {
            item: elsewhere
            holes: controlCenter.holes.concat([{
                x: controlCenter.screen.width - controlCenter.panelWidth,
                y: controlCenter.topInset,
                width: controlCenter.panelWidth,
                height: controlCenter.screen.height - controlCenter.topInset
            }])
        }
        Item {
            id: elsewhere
            anchors.fill: parent
            TapHandler {
                id: outsideTap
                property string on: ""
                onPressedChanged: if (pressed) on = controlCenter.standing
                onTapped: if (on === controlCenter.standing) controlCenter.tappedOutside()
            }
        }
    }
    function tappedOutside() {
        // a finger is on the panel, or two were.
        if (motion.swipe.fingers > 0) return
        dismiss()
    }
    function dismiss() {
        if (expansion.shown) goBack()
        else closeRequested()
    }

    Item {
        id: nothing
        width: 0
        height: 0
    }

    // keyboard back pops one level (member → group → slot). a Shortcut
    // runs before the expansion's own Esc handler, which dismisses outright.
    Shortcut {
        sequences: ["Escape", "Back"]
        enabled: motion.usable
        onActivated: if (expansion.shown) controlCenter.goBack(); else controlCenter.escaped()
    }
    property bool escaping: false
    function escaped() {
        escaping = true
        closeRequested()
        escaping = false
    }

    // anchored right, below any reserved strip: its
    // origin on the output is what it lost on each side.
    Primitives.GlassBackdrop {
        id: snapshot
        screen: controlCenter.screen
        mapped: controlCenter.visible
        // not the room beside it: a stretched card has the lens's own slack there.
        glassColumn: controlCenter.panelWidth
        // 12px gaps isolate every tile's gradient stencil. the expansion
        // has its own sampler and can shrink to a sliver: keep the column.
        copyBounds: !expansion.active && pages.layers.length === 1 && controlCenter.panelWidth === Grid.fullWidth
            ? Qt.rect(outputOrigin.x + controlCenter.room - 80, 0, controlCenter.panelWidth + 80, height) : null
        outputOrigin: Qt.point(controlCenter.screen.width - controlCenter.width, controlCenter.screen.height - controlCenter.height)
    }

    // the resolved radii a tile's outline wears.
    function metricsOf(tile) {
        switch (tile.key) {
            case "connectivity": return connectivityCard.metrics
            case "output": return outputCard.metrics
            case "battery": return battery.frame.metrics
            case "display": return brightness.frame.metrics
            case "sound": return soundCard.metrics
        }
        const r = Math.min(tile.radius, tile.rect.width / 2, tile.rect.height / 2)
        return { topLeft: r, topRight: r, bottomRight: r, bottomLeft: r, padding: 0, border: 0 }
    }
    // the grid's lower edge at rest, as far as the window shows it. off the
    // screen, not the window: that has no height yet as it maps, and a pull
    // measured against it is a wild throw.
    readonly property real restBottom: Math.min(screen.height - inset.position, grid.height - Grid.padding)
    // where the grid is drawn: scrolled, and stretched past an end.
    readonly property real scrolled: flickable.contentY - past.offset
    // the grid's span in the viewport: scrolling and expansion move it (and
    // the glass with it) over the frozen snapshot; the pixels stay put.
    readonly property real glassTop: panelTopGap - scrolled
    readonly property real glassBottom: glassTop + grid.height - Grid.padding - panelTopGap
    // one painter's outlines, relative to its strip's top and the window's
    // left edge. a lifted slot has none: it is the expansion card while
    // that is out, and its place stays empty.
    function glassShapes(draw) {
        return panelGrid.tiles.filter(tile => draw.keys.includes(tile.key) && !(expansion.active && tile.key === lifted)).map(tile => ({
            x: tile.rect.x,
            y: tile.rect.y - draw.y,
            width: tile.rect.width,
            height: tile.rect.height,
            metrics: metricsOf(tile)
        }))
    }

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

    // the window's still frame: input is masked to it, and the drag up is told
    // here, under everything, whatever took the press.
    Item {
        id: stage
        anchors.fill: ground
        anchors.topMargin: controlCenter.topInset
        Primitives.SlideDrag {
            slide: controlCenter.grip ?? motion
            upward: true
            enabled: motion.usable && !controlCenter.lent && controlCenter.grip !== null && slide.mapped
        }
        // below the grid as it is drawn now, moving or not; beside it is
        // `outside`'s. an open card's own catcher moves with the panel, and
        // leaves this what it uncovers.
        TapHandler {
            onTapped: (point) => {
                if (motion.swipe.phase === "cancelled") return
                if (expansion.active || point.position.y > controlCenter.glassBottom + controlCenter.slideY) controlCenter.dismiss()
            }
        }
    }
    // the layer the finger that is down moves, the top card or the panel, until it lifts;
    // null once that layer is gone. `lent`: it is on something that scrolls, and
    // moves neither.
    property var grip: motion
    property bool lent: false
    function unpin() { for (const card of pages.layers) card.pinned = false }
    function gripAt(x, y) {
        unpin()
        for (const card of pages.layers) {
            if (!card.active || !card.shown && !card.covers(x, y - whole.y)) continue
            lent = card.scrollsAt(x, y - whole.y)
            card.pinned = !lent
            grip = card.sheet
            return
        }
        lent = flickable.interactive
        grip = motion
    }
    // the panel, its tiles and card in one.
    readonly property real slideY: -motion.offset
    Primitives.Arriving {
        id: whole
        // nothing shows yet: what comes in meanwhile is no change (primitives/Settled.qml).
        readonly property bool settling: !snapshot.revealed
        slide: motion
        parent: page.body
        x: controlCenter.room
        y: inset.position + controlCenter.slideY
        width: controlCenter.panelWidth
        height: controlCenter.height - inset.position
        edge: Item.Top
    }

    // the grid and the card out of it: all of the panel, or what the cards over
    // it refract.
    Item {
        id: floor
        parent: pages.holderAt(0)
        width: whole.width
        height: whole.height
    }

    Primitives.UnderBar {
        id: page
        anchors.fill: parent
        edge: inset.position
        fades: !(controlCenter.beneath && controlCenter.bar.letsThrough)
        crossed: inset.position > 0 && motion.revealed && (controlCenter.slideY < 0 || controlCenter.scrolled > 0 || pages.layers.some(card => card.cardRect !== null && card.cardRect.y < 0))
    }

    // a grid taller than the screen ends where it does at rest, on its way too:
    // under a pulling finger there is nothing. its top is `page`'s to cut.
    Item {
        id: cut
        parent: floor
        y: -controlCenter.height
        width: floor.width
        height: floor.height - y
        clip: true
    }

    Item {
        id: stack
        parent: cut
        // back to where `floor` starts.
        y: -cut.y
        width: floor.width
        height: floor.height
        // hidden, not invisible, while the snapshot is taken.
        opacity: snapshot.revealed ? 1 : 0

        // one painter per five outlines (grid.ts batchShapes), sized to the
        // strip they span plus spill; the window's edge clips whatever has
        // scrolled past it.
        Repeater {
            model: controlCenter.panelGrid.draws.length
            Primitives.LiquidGlass {
                required property int index
                readonly property var draw: controlCenter.panelGrid.draws[index] ?? { y: 0, height: 0, keys: [] }
                x: -spec.spill
                y: draw.y - controlCenter.scrolled - spec.spill
                width: stack.width + spec.spill * 2
                height: draw.height + spec.spill * 2
                visible: shapes.length > 0
                spec: Design.Theme.t.liquidGlass
                // separate clear tiles: never join them (docs/MATERIAL.md).
                // merge stays at its default, 0.
                tint: "clear"
                backdrop: snapshot.texture
                shapes: controlCenter.glassShapes(draw)
            }
        }

        Flickable {
            id: flickable
            anchors.fill: parent
            contentWidth: width
            contentHeight: controlCenter.grid.height
            // `cut` cuts it, and `page` where the bar is.
            Primitives.Overscroll { id: past; target: flickable }
            // disabled, qt takes the grab of what is pressed or held in it.
            enabled: !expansion.active
            // the grid holds still under a card, collapsing too; closing ends
            // a flick or drag, which would never report its own end. one that
            // fits doesn't scroll: a drag moves the panel.
            interactive: motion.usable && !expansion.active && contentHeight > height + 0.5

            // under every tile: a hold on what no control takes.
            Controls.HoldArea {
                id: gridArea
                cursorShape: Qt.ArrowCursor
                width: flickable.contentWidth
                // not the padding below them: a tap there is outside.
                height: flickable.contentHeight - Grid.padding
                onHeld: {
                    const tile = Grid.tileAt(controlCenter.panelGrid, pressX, pressY)
                    if (tile) controlCenter.request(tile.key)
                }
            }

            // ── connectivity · 2×2: two round radios, then status + disclosure
            Tile {
                id: connectivityCard
                visible: controlCenter.panelGrid.own.connectivity !== null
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
                            // beside the disc: still this radio's hold.
                            Controls.HoldArea {
                                anchors.fill: parent
                                cursorShape: Qt.ArrowCursor
                                onHeld: controlCenter.openDetail("wifi", "connectivity")
                            }
                            Controls.RoundToggle {
                                anchors.centerIn: parent
                                ink: connectivityCard.ink
                                label: "wi-fi"
                                symbol: "wifi"
                                offSymbol: "wifi.slash"
                                checked: controlCenter.wifiOn
                                known: controlCenter.wifi !== null
                                target: String(checked)
                                pending: controlCenter.wifiPending !== null && controlCenter.wifiPending.op === "setEnabled"
                                onToggled: function(next) { controlCenter.wifiInvoke("power", "setEnabled", next) }
                                holdEnabled: true
                                onHeld: controlCenter.openDetail("wifi", "connectivity")
                            }
                        }

                        Item {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            // beside the disc: still this radio's hold.
                            Controls.HoldArea {
                                anchors.fill: parent
                                cursorShape: Qt.ArrowCursor
                                onHeld: controlCenter.openDetail("bluetooth", "connectivity")
                            }
                            Controls.RoundToggle {
                                anchors.centerIn: parent
                                ink: connectivityCard.ink
                                label: "bluetooth"
                                symbol: "bluetooth"
                                offSymbol: "bluetooth.slash"
                                readonly property var face: controlCenter.registry.face("bluetooth")
                                readonly property var pend: controlCenter.registry.pendingFor("bluetooth")
                                checked: face !== null && face.on === true
                                known: face !== null
                                target: String(checked)
                                pending: pend !== null && pend.op === "setEnabled"
                                onToggled: function(next) { controlCenter.gridInvoke("bluetooth", "setEnabled", next) }
                                holdEnabled: true
                                onHeld: controlCenter.openDetail("bluetooth", "connectivity")
                            }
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
                        readonly property string btFault: controlCenter.gridText("bluetooth")
                        detail: btPend !== null && btPend.op === "setEnabled" ? "bluetooth…"
                            : btFault !== "" ? "bluetooth " + btFault
                            : btFace === null ? "bluetooth…"
                            : btFace.on ? (btFace.summary === "on" ? "bluetooth on" : btFace.summary) : "bluetooth off"
                        // the cluster discloses all members, even with radios off.
                        expanded: controlCenter.expanded === "connectivity"
                        onToggled: function(next) { if (next) controlCenter.openGroup(); else controlCenter.closeExpansion() }
                        // group chrome: a hold expands the group too.
                        holdEnabled: true
                        onHeld: controlCenter.openGroup()
                    }
                }
            }

            // ── output · 2×1 pill: current sink; opens the sink list over the grid
            Tile {
                id: outputCard
                visible: controlCenter.panelGrid.own.output !== null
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
                        holdEnabled: true
                        onHeld: controlCenter.openDetail("sound", "output")
                    }
                }
            }

            // ── battery · 2×1 pill: % and power mode; opens the modes over the grid
            BatteryModule {
                id: battery
                visible: controlCenter.panelGrid.own.battery !== null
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
                holdEnabled: true
                onHeld: controlCenter.openDetail("battery", "battery")
            }

            // ── display · 4×1 slider card
            BrightnessModule {
                id: brightness
                visible: controlCenter.panelGrid.own.display !== null
                x: controlCenter.grid.display.x
                y: controlCenter.grid.display.y
                width: controlCenter.grid.display.width
                height: controlCenter.grid.display.height
                frame.tint: "clear"
                frame.backdrop: snapshot.texture
                registry: controlCenter.registry
                open: controlCenter.mapped
                driver: controlCenter.registry.supplied === null
                holdEnabled: true
                // tap or hold: the displays list (every display's brightness, then its page).
                onHeld: controlCenter.openDetail("displays", "display")
                onDisclosed: controlCenter.openDetail("displays", "display")
            }

            // ── sound · 4×1 slider card: % and on/off switch in a 44px
            // header, a 44px track below.
            Tile {
                id: soundCard
                visible: controlCenter.panelGrid.own.sound !== null
                rect: controlCenter.grid.sound
                // a rounded card like display's, not a pill (refs/12).
                radius: 28

                // the header's non-switch area: a short tap opens the detail.
                // under the header's children, so the switch keeps its taps.
                Controls.HoldArea {
                    x: controlCenter.tileInset
                    width: parent.width - controlCenter.tileInset * 2
                    height: 44
                    onClicked: controlCenter.openDetail("sound", "sound")
                    onHeld: controlCenter.openDetail("sound", "sound")
                }

                ColumnLayout {
                    anchors.fill: parent
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    Controls.CardHeader {
                        id: soundHeader
                        ink: soundCard.ink
                        rowHeight: 44
                        // only the track and symbol stop at 100%; the label shows the reading.
                        readonly property var st: controlCenter.registry.stateOf("sound")
                        readonly property var pend: controlCenter.registry.pendingFor("sound")
                        readonly property bool bound: st !== null && st.bound
                        readonly property real level: bound ? Math.max(0, Math.min(100, st.volume)) / 100 : 0
                        readonly property bool muted: bound && st.muted
                        symbol: muted || !bound ? "speaker.slash.fill" : "speaker.wave.3.fill"
                        symbolValue: level
                        known: bound
                        title: "sound"
                        readonly property string fault: controlCenter.gridText("sound")
                        readonly property var sink: st === null ? undefined : st.sinks.find(x => x.id === st.current)
                        detail: fault !== "" ? fault : (muted ? "muted · " : "") + (sink ? sink.label : st === null ? "…" : "no output")

                        Controls.Signs {
                            registry: controlCenter.registry
                            ids: controlCenter.panelGrid.own.sound ? controlCenter.panelGrid.own.sound.with : []
                            ink: soundCard.ink
                        }

                        Primitives.T {
                            ink: soundCard.ink
                            text: soundHeader.bound ? soundHeader.st.volume + "%" : "…"
                            numeric: true
                            size: "footnote"
                            tone: "muted"
                        }

                        Controls.Switch {
                            id: soundSwitch
                            // not known yet, or no output: neither on nor off.
                            visible: soundHeader.bound
                            ink: soundCard.ink
                            target: soundHeader.st === null ? "" : JSON.stringify([soundHeader.st.current, soundHeader.muted])
                            checked: soundHeader.bound && !soundHeader.muted
                            known: soundHeader.bound
                            disabled: !soundHeader.bound || (soundHeader.pend !== null && soundHeader.pend.op === "setMuted")
                            holdEnabled: true
                            onHeld: controlCenter.openDetail("sound", "sound")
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
                        known: soundHeader.bound
                        enabled: soundHeader.bound && (!soundHeader.pend || soundHeader.pend.op === "setVolume")
                        target: soundHeader.st !== null ? soundHeader.st.current ?? "" : ""
                        holdEnabled: true
                        onHeld: controlCenter.openDetail("sound", "sound")
                        onChangeEnd: function(val) {
                            const c = controlCenter.registry.rangeCall("sound", "volume", val)
                            if (c) controlCenter.setVolume(c)
                        }
                    }
                }
                // the header's disclosure span for the expansion's catcher:
                // title and percent, up to the switch (never the switch).
                Item {
                    id: soundDisclosure
                    x: controlCenter.tileInset
                    width: Math.max(0, soundHeader.x + soundSwitch.parent.x + (soundSwitch.visible ? soundSwitch : soundChevron).x - Design.Theme.t.space2)
                    height: 44
                }
            }

            // ── every other slot layout.json places.
            Repeater {
                id: slotTiles
                model: controlCenter.panelGrid.slots.length
                Controlcenter.Slot {
                    required property int index
                    readonly property var tile: controlCenter.panelGrid.slots[index] ?? { key: "", id: "", family: "disc", radius: 0, rect: { x: 0, y: 0, width: 0, height: 0 } }
                    x: tile.rect.x
                    y: tile.rect.y
                    width: tile.rect.width
                    height: tile.rect.height
                    radius: tile.radius
                    backdrop: snapshot.texture
                    registry: controlCenter.registry
                    vertical: tile.id
                    family: tile.family
                    live: controlCenter.mapped
                    fault: live ? controlCenter.gridText(tile.id) : ""
                    onCalled: function(action) { controlCenter.gridInvoke(tile.id, action.op, action.input) }
                    onRanged: function(fraction) {
                        const c = controlCenter.registry.slotRangeCall(tile.id, fraction)
                        if (c) controlCenter.gridInvoke(tile.id, c.op, c.input)
                    }
                    onOpened: controlCenter.openDetail(tile.id, tile.key)
                    onHeld: controlCenter.openDetail(tile.id, tile.key)
                }
            }
        }
    }

    // ── the one expansion: lifts out of its slot, over the grid.
    Controlcenter.ExpansionLayer {
        id: expansion
        parent: floor
        // said, as items given a parent this way come in any order.
        z: 1
        width: floor.width
        height: floor.height
        opacity: stack.opacity
        viewed: controlCenter.shownView
        shown: Grid.expansionShown(controlCenter.mapped, controlCenter.lifted, controlCenter.expanded) && controlCenter.asWanted
        backdrop: snapshot.texture
        // levels 1-2 it refracts, live while it moves: a sibling below this
        // layer, so the capture never holds the card.
        grid: stack
        readonly property var slot: controlCenter.lifted === "" ? null : controlCenter.slotOf(controlCenter.lifted)
        source: slot === null ? null : {
            x: slot.rect.x,
            y: slot.rect.y - controlCenter.scrolled,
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
        roam: controlCenter.roam
        content: expansionContent
        covered: pages.layers[0] !== expansion
        // Esc/back pop one level (the Shortcut above usually wins).
        onDismissed: controlCenter.goBack()
        onThrown: controlCenter.closeExpansion()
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
            { key: "sound", item: soundChevron }
        ].concat(controlCenter.slotDisclosures(slotTiles.count))
        // of two fingers the second still clicks: neither is a tap.
        onRequested: function(key) { if (motion.swipe.phase !== "cancelled") controlCenter.request(key) }
        onClosed: {
            // the same tile may be wanted with another view.
            controlCenter.lifted = ""
            controlCenter.lifted = Grid.liftOnClosed(controlCenter.expanded)
        }
    }
    // ── and the ones out of rows in it, over it.
    Controlcenter.Pages {
        id: pages
        registry: controlCenter.registry
        newHoldKey: controlCenter.newHoldKey
        deaf: motion.swipe.phase === "cancelled"
        host: whole
        floorItem: floor
        base: expansion
        onDropping: (card) => { if (controlCenter.grip === card.sheet) controlCenter.grip = null }
        panel: expansion.panel
        roam: controlCenter.roam
        backdrop: snapshot.texture
    }

    function retire(): void { fingers.retire() }
    Primitives.Fingers {
        id: fingers
        anchors.fill: parent
        showing: motion.mapped
        onReset: {
            motion.cleared()
            controlCenter.unpin()
            for (const card of pages.layers) card.sheet.cleared()
            watch.reset()
        }
        onLanded: (x, y, device, id) => {
            if (motion.swipe.fingers === 0) controlCenter.gripAt(x - controlCenter.room, y)
            watch.landed(x, y)
            motion.landed(-y, x, id)
            for (const card of pages.layers) card.sheet.landed(-y, x, id)
        }
        onMoved: (x, y, velocity, id) => {
            watch.moved(x, y)
            motion.moved(-y, x, id)
            for (const card of pages.layers) card.sheet.moved(-y, x, id)
        }
        onLifted: (released) => {
            motion.lifted()
            if (motion.swipe.fingers === 0) controlCenter.unpin()
            for (const card of pages.layers) card.sheet.lifted()
            watch.lifted(released)
        }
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
        }
        // in the viewport's top right, wherever the grid is scrolled.
        if (key === Grid.unplacedKey) return { rect: Grid.unplacedRect(panelWidth, panelTopGap + scrolled), item: null, radius: 6 }
        for (let i = 0; i < slotTiles.count; i++) {
            const item = slotTiles.itemAt(i)
            if (item && item.tile.key === key) return { rect: item.tile.rect, item: item, radius: item.tile.radius }
        }
        return null
    }
    function slotDisclosures(count) {
        const out = []
        for (let i = 0; i < count; i++) {
            const item = slotTiles.itemAt(i)
            if (item) out.push({ key: item.tile.key, item: item.disclosure })
        }
        return out
    }

    // ── expansion contents (ExpansionLayer's `content`): the group card or
    // the route's detail card, laid out once at the card's open width. back
    // collapses it into the slot.
    readonly property var groupMembers: panelGrid.own.connectivity ? panelGrid.own.connectivity.ids : []
    Component {
        id: expansionContent
        Item {
            implicitHeight: (page.item ? page.item.implicitHeight : 0) + (guests.ids.length > 0 ? guests.implicitHeight : 0)
            // a Loader sizes its item to itself: the inset lives here.
            Loader {
                id: page
                x: controlCenter.tileInset
                width: parent.width - controlCenter.tileInset * 2
                sourceComponent: controlCenter.shownView === "group" ? groupCard
                    : controlCenter.shownView === "displays" ? displaysCard
                    : controlCenter.shownView !== "" ? detailCard : null
            }
            Controls.Guests {
                id: guests
                x: page.x
                y: page.item ? page.item.implicitHeight : 0
                width: page.width
                registry: controlCenter.registry
                ids: Grid.guestsOf(controlCenter.panelGrid, controlCenter.lifted, controlCenter.shownView)
                newHoldKey: controlCenter.newHoldKey
                wanted: controlCenter.asked
                live: expansion.shown
                ink: expansion.ink
                outer: controlCenter.rowOuter
            }
        }
    }

    Component {
        id: detailCard
        Controls.DetailCard {
            registry: controlCenter.registry
            vertical: controlCenter.shownView
            holdKey: controlCenter.newHoldKey()
            // discovery only while it's the card shown, not collapsing or
            // waiting for another slot's card.
            live: expansion.shown
            ink: expansion.ink
            outer: controlCenter.rowOuter
            // the settings window is a later slice: no footer yet.
            openSettings: null
            more: null
            asked: controlCenter.asked
            onBack: controlCenter.goBack()
        }
    }

    // the displays list (controls/DisplaysList.qml): a row per display with
    // its brightness, a chevron to its page.
    Component {
        id: displaysCard
        Controls.DisplaysList {
            registry: controlCenter.registry
            holdKey: controlCenter.newHoldKey()
            ink: expansion.ink
            outer: controlCenter.rowOuter
            onOpened: function(output) { controlCenter.push("displays:" + output) }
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
                    Accessible.onPressAction: controlCenter.goBack()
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
                        required property int index
                        required property string modelData
                        // an odd last one takes the row.
                        Layout.columnSpan: index % 2 === 0 && index === controlCenter.groupMembers.length - 1 ? 2 : 1
                        // the card that grows out of it (controlcenter/Pages.qml).
                        readonly property string opens: modelData
                        readonly property real radius: 28
                        readonly property var face: controlCenter.registry.face(modelData)
                        readonly property var view: controlCenter.registry.slot(modelData)
                        readonly property var avail: controlCenter.registry.avail[modelData] ?? { status: "loading" }
                        readonly property string fault: controlCenter.gridText(modelData)
                        Layout.fillWidth: true
                        Layout.preferredHeight: 156
                        Accessible.role: Accessible.Button
                        Accessible.name: controlCenter.registry.titleOf(modelData)
                        Accessible.onPressAction: controlCenter.push(modelData)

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
                            symbol: cell.view.symbol
                            checked: cell.view.toggle !== null && cell.view.toggle.on
                            pending: cell.view.toggle !== null && cell.view.toggle.busy
                            enabled: cell.view.ready
                            known: cell.view.ready
                            target: JSON.stringify(cell.view.toggle)
                            onToggled: {
                                const t = cell.view.toggle
                                if (t === null || t.asks) controlCenter.push(cell.modelData)
                                else controlCenter.gridInvoke(cell.modelData, t.action.op, t.action.input)
                            }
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
                                    text: cell.fault !== "" ? cell.fault
                                        : cell.face !== null ? cell.face.summary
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
        holdShown([])
    }
}
