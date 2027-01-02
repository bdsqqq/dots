// NotificationCenter.qml
// the notification center, like macOS's: a full-height column on the right
// listing the history of notifications (NotificationHistory.qml), grouped by
// app like the popups (stack.ts groupSlots, peeks, "show less" + ×), over a
// progressive edge blur that grows from the right bezel and fades to nothing
// toward the centre (center.ts edgeAt, shaders/edgeblur.frag).
//
// opens from a right-edge pull, following the finger (EdgeStrips.qml; lisgd's
// swipe, ../niri/home.nix, where no strip is), or `qs ipc call
// notifications toggleCenter`; closes on Escape, a tap outside the cards, or
// a swipe back toward the bezel. it owns the right while open
// (primitives/surfaces.ts "center"): popups park, the launcher and control
// center take over only by closing it (latest open wins).
//
// the window covers the output (its coordinates are the capture's) and maps
// only while open or animating: closed, nothing captures, paints or ticks.
// under a finger the column slides whole, 1:1. opened or closed by a tap it moves
// the last bit only and clears up as it does, the backdrop with it, all on one
// Fluid; by a key or IPC it is there, or gone, at once (primitives/Slide.qml
// `near`, `keyed`). a group opens in the list, not over it, so a drag on one is
// the column's. niri blurs the backdrop, in the frame it draws the windows in
// (primitives/NiriBlur.qml), and the center only its veil over it; the live
// capture is for the cards' glass, and runs while there is a card. without that
// niri the backdrop is one ShaderEffect over the capture's mipmapped texture,
// only as wide as the band.
//
// TODO: widgets below the notifications (calendar, batteries, reminders in
// the refs) are out of scope for now.
//
// @prop isOpen - controlled by the shell
// @prop keyed - a key or IPC asked for the last change of `isOpen`
// @prop history - the shell's NotificationHistory
// @prop holes - what others take on this output (primitives/Cover.qml)
// @prop keyboardYield - the display revert prompt has the keyboard (../shell.qml)
// @prop topInset - px to keep clear at the top (the bar), 0 for none
// @signal closeRequested - Escape, a tap outside, or a swipe back
// @prop following, ended() - an inward swipe from the edge lisgd watches, on the
//   open center (primitives/EdgePull.qml): nothing comes of it here, but lisgd
//   reports it too
// @signal unmapped - the window left the screen (the shell's settle waits for it)
// @prop slide - read-only: its primitives/Slide.qml, for the edge strip to pull
// @prop position - read-only: the column's, 0 out past the bezel, 1 home
// @fn forceUnmap() - unmap a closing center now (the shell's settle watchdog)

import QtQuick
import Quickshell
import Quickshell.Wayland
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols
import "primitives/FrameLogic.js" as Logic

PanelWindow {
    id: center

    required screen
    property bool isOpen: false
    property bool keyed: false
    property bool escaping: false
    required property QtObject history
    property real topInset: 0
    property var holes: []
    property bool keyboardYield: false
    // the bar shows above this output: the center leaves its strip to it (no
    // paint, no input there) and carries the bar's fade below it.
    readonly property bool barShown: paintInset > 0
    // the bar is a veil over a live fullscreen window on this output (Bar.qml
    // edgeveil.frag): the center's blur fades in below its strip (center.ts
    // seamWeight) instead of stepping from live pixels to captured blur.
    property bool barVeiled: false
    // this center draws that seam now: the bar leaves its band below the
    // strip to it (Bar.qml centerSeam), so neither darkens it twice.
    readonly property bool seamShown: barShown && barVeiled && revealed && progress > 0.001
    // over niri's blur the bar is a veil too (Bar.qml blurred), and leaves this
    // band below `paintInset` to the center while it paints, whichever is on top.
    property bool barBlurred: false
    readonly property bool paints: revealed && progress > 0.001
    // where it starts, which the bar says (Bar.qml centerInset): its strip is the
    // bar's for longer than the column makes room for it (`topInset`).
    property real paintInset: topInset
    // how far in the bar's fade is, 0..1 (Bar.qml centerFade).
    property real barFade: barShown ? 1 : 0
    // the right band's strength, for the bar's strip: the center neither
    // paints nor takes input there (the bar's clock and taps stay live), so
    // the bar draws this band under its own content (Bar.qml centerBand).
    readonly property real edgeProgress: progress
    // where the band really starts, and how far in from the bezel: on whole
    // physical px, so up to one further than `paintInset` and `band` say.
    readonly property real paintedTop: edgeBlur.y
    readonly property real paintedBand: width - edgeBlur.x

    // niri blurs behind the whole band, and where the bar's is too, by the larger
    // radius. the veil does alike (shaders/edgeveil.frag `besides`): the bar draws
    // its own, all of it and always, and the center what that lacks. nothing is
    // handed over, which two windows can't do in one frame. a niri that only
    // blurs behind the bar leaves the center its capture.
    readonly property bool niriBlurs: niriBlur.item?.shares ?? false
    // under a veiled bar, as far in as that is: where the blur starts, the strip's
    // edge, and where it is all there.
    readonly property real seamTop: barVeiled ? Design.Theme.t.barHeight * barFade : 0
    readonly property real seamEnd: barVeiled ? Logic.barBand(Design.Theme.t.barHeight) * barFade : 0
    Loader {
        id: niriBlur
        source: Qt.resolvedUrl("primitives/NiriBlur.qml")
        onLoaded: {
            item.window = center
            item.ask = Qt.binding(() => !center.niriBlurs || !center.paints ? null : {
                band: veil.band, progress: veil.progress, blurMax: edgeBlur.blurMax,
                seamTop: center.seamTop, seamEnd: center.seamEnd, topVeil: veil.topVeilMax, rightVeil: veil.veilMax
            })
        }
    }
    // some card's glass needs the capture.
    readonly property bool lensed: rows.length > 0
    // it runs from the first one until the window unmaps, without a card too:
    // paused it would keep an old frame, and nothing tells when the next one is
    // in, so a card could show the old one and jump.
    property bool captures: false
    // the center can be drawn. over niri's blur only cards wait for a capture,
    // and once it shows, only they do.
    property bool revealed: false
    function look(): void {
        if (!mapped) {
            captures = revealed = fresh = false
            return
        }
        if (lensed || !niriBlurs) captures = true
        if (!captures || snapshot.revealed) revealed = true
        if (snapshot.revealed) fresh = true
    }
    onNiriBlursChanged: look()
    onLensedChanged: look()
    // latched, so a capture that ends takes no card from under a finger.
    property bool fresh: false
    readonly property bool glassFresh: !niriBlurs || fresh

    signal closeRequested()
    // the exit has played and the window left: the shell settles after this.
    signal unmapped()
    signal ended()

    readonly property int popupWidth: 320
    readonly property int sideGap: Design.Theme.t.space4
    readonly property int columnWidth: popupWidth + sideGap * 2
    readonly property int cardRadius: Design.Theme.t.cardRadius
    readonly property int cardGap: Design.Theme.t.space2
    readonly property real titleHeight: 44
    readonly property var spec: Design.Theme.t.liquidGlass
    readonly property real spill: spec.spill
    readonly property real band: Logic.edgeBand(width, columnWidth)

    // open, close, the edge pull and the drag back all move this.
    readonly property alias slide: motion
    function retire(): void { fingers.retire() }
    readonly property alias position: motion.position
    readonly property alias mapped: motion.mapped
    readonly property alias usable: motion.usable
    readonly property real progress: motion.progress * motion.there.progress
    readonly property alias following: watch.following
    function forceUnmap(): void { motion.forceUnmap() }
    Primitives.Slide {
        id: motion
        isOpen: center.isOpen
        revealed: center.revealed
        travel: center.columnWidth
        blank: center.sideGap
        size: travel
        openFrom: Logic.edgeOpenFrom(travel)
        closeFrom: 1 - Logic.centerDismiss
        near: Design.Theme.t.layerNear
        keyed: center.keyed || center.escaping
        back: Design.Theme.t.layerBack
        onOpening: {
            // each opening starts at the newest, like macOS.
            list.positionViewAtBeginning()
            // positionViewAtBeginning lands at 0, not past the top margin.
            list.contentY = list.start
        }
        onUnmapped: {
            center.expanded = Object.create(null)
            center.unmapped()
        }
        onCloseRequested: center.closeRequested()
        onLost: fingers.retire()
    }
    Connections {
        target: snapshot
        // revealed without a capture, the first showing doesn't animate. only
        // here: a reopening mid-exit turns around, capture or not.
        function onRevealedChanged(): void {
            center.look()
            if (center.isOpen && motion.pull === null && snapshot.revealed && snapshot.timedOut && !snapshot.texture) motion.arrive()
        }
    }
    // lisgd's edge is deeper than the strip: this watches the rest of it for
    // its swipes, which move nothing.
    Primitives.EdgePull {
        id: watch
        zone: "right"
        by: "center"
        bezel: center.width
        reach: Logic.lisgdEdge / snapshot.pixelRatio
        showing: center.mapped
        opened: true
        onEnded: center.ended()
    }

    anchors {
        top: true
        bottom: true
        left: true
        right: true
    }
    exclusionMode: ExclusionMode.Ignore
    visible: mapped
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-notification-center"
    WlrLayershell.keyboardFocus: !motion.takes ? WlrKeyboardFocus.None
        : keyboardYield ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive

    // closing, or dragged out of sight: input drops at once.
    mask: Primitives.Cover {
        item: motion.takes ? stage : emptyMask
        holes: center.holes
    }
    Item { id: emptyMask; width: 0; height: 0 }

    Primitives.GlassBackdrop {
        id: snapshot
        screen: center.screen
        mapped: center.visible && center.captures
        mipmap: true
        // the softened band itself feeds the cards. leave a tap radius and
        // half a level-4 texel outside it, on an integral physical pixel.
        compact: width * pixelRatio > 1024 && width * pixelRatio % 16 === 0 && region.width * pixelRatio <= 1024
        region: {
            const columns = Logic.captureSpan(center.columnWidth + Logic.edgeFadePast
                + Math.max(Logic.edgeBlurMax, Logic.barBlurMax) + 8, pixelRatio)
            return Logic.glassAligned(width, height, pixelRatio) && width > columns
                ? Qt.rect(width - columns, 0, columns, height) : Qt.rect(0, 0, 0, 0)
        }
    }

    // the history in display order (groups contiguous at their newest), and
    // which groups the user opened; forgotten on close.
    property var expanded: Object.create(null)
    readonly property var rows: {
        const entries = history ? history.entries : []
        const order = Logic.centerOrder(entries.map(e => e.key))
        return order.map(i => entries[i])
    }
    // rows by id, for the delegates (an entry's detach updates in place).
    readonly property var byId: {
        const out = Object.create(null)
        for (const e of rows) out[e.id] = e
        return out
    }

    // the list's model: one { eid } per row, mutated in place (center.ts
    // modelOps) so a dismissal or an arrival never resets the delegates or
    // the scroll; the rows that stay hold their viewport place (list.hold).
    // a collapsed group's hidden members have no row: at no height they would
    // all be in view, and the list would build every one.
    ListModel { id: rowModel }
    onRowsChanged: syncModel()
    onExpandedChanged: syncModel()
    Component.onCompleted: syncModel()
    // the entries as last synced, { id, key } in display order, and their slots.
    property var synced: []
    property var slots: []
    // each row's { slot, spaced }, by id: its index shifts as hidden ones come.
    property var places: Object.create(null)
    function listed(): var {
        const out = []
        for (let i = 0; i < rowModel.count; i++) out.push(rowModel.get(i).eid)
        return out
    }
    function relist(after): void {
        const ops = Logic.modelRuns(Logic.modelOps(listed(), after))
        for (const o of ops) {
            if (o.op === "remove") rowModel.remove(o.at, o.count)
            else if (o.op === "insert") rowModel.insert(o.at, o.ids.map(id => ({ eid: id })))
            else rowModel.move(o.from, o.to, 1)
        }
        if (ops.length > 0) list.forceLayout()
    }
    // rows for these too, where they belong.
    function fill(ids): void {
        if (ids.length === 0) return
        const had = listed()
        relist(synced.map(r => r.id).filter(id => had.includes(id) || ids.includes(id)))
    }
    // an opening group moves at once: its members' rows come bare, only their
    // height (`measure`). each one's glass and card follow together between
    // frames, from the top: all of them in one go would drop frames.
    property bool bare: false
    property bool making: false
    Timer {
        interval: 1
        repeat: true
        running: center.making
        onTriggered: {
            const end = Date.now() + 5
            do if (!center.dress()) {
                center.making = Object.keys(center.births).length > 0
                return
            }
            while (Date.now() < end)
        }
    }
    function dress(): bool {
        const items = list.rowItems().filter(it => it && it.shown)
        const next = items.find(it => !it.glazed || !it.wanted)
        if (next) next.glazed = next.wanted = true
        return !!next
    }
    NotificationItem {
        id: ruler
        width: center.popupWidth
        visible: false
        enabled: false
        iconActive: false
        notification: ({ summary: "", body: "", appName: "" })
    }
    function measure(notice): real {
        ruler.notification = notice
        ruler.settle()
        return ruler.implicitHeight
    }
    // an opening group's members, by id: they come with its first step, already
    // grown that far (`birth` in the delegate), so the list builds only as many
    // as it has room for. one that comes into view later is full height.
    property var births: Object.create(null)
    Component {
        id: birthType
        QtObject {
            id: birth
            required property var ids
            property real grown: 0
            // the rows' own `Behavior on height`, started with theirs.
            readonly property NumberAnimation run: NumberAnimation {
                target: birth
                property: "grown"
                to: 1
                duration: 150
                easing.type: Easing.OutQuint
                running: true
                onFinished: center.grew(birth)
            }
            onGrownChanged: if (grown > 0) center.enter(birth)
        }
    }
    function enter(birth): void {
        const ids = birth.ids.filter(id => births[id] === birth)
        if (ids.length === 0) return
        bare = true
        fill(ids)
        // the list's own height follows its rows': what that makes room for.
        list.forceLayout()
        bare = false
        const left = Object.assign(Object.create(null), births)
        for (const id of ids) delete left[id]
        births = left
    }
    function grew(birth): void {
        for (const it of list.rowItems()) if (it && it.birth === birth) it.letGo()
        birth.destroy()
    }
    // closed on an open group: the cards that fit in its room come with the
    // next opening, one at a time until the backdrop is there to show them on.
    property bool lacking: false
    onMappedChanged: {
        look()
        if (!mapped) lacking = Object.keys(expanded).length > 0
        else if (lacking && snapshot.revealed) catchUp(Infinity)
    }
    readonly property bool catchingUp: lacking && mapped
    Timer {
        interval: 1
        repeat: true
        running: center.catchingUp
        onTriggered: center.catchUp(1)
    }
    Connections {
        target: snapshot
        function onRevealedChanged(): void { if (snapshot.revealed && center.lacking) center.catchUp(Infinity) }
    }
    function catchUp(count: real): void {
        const had = listed()
        const left = synced.map(r => r.id).filter(id => places[id].slot.shown && !had.includes(id))
        const next = left.slice(0, count)
        fill(next)
        // one the list has no room for: nor has it for the rest.
        if (left.length > next.length && next.every(id => list.built(id))) return
        lacking = false
        fill(left)
    }
    function syncModel(): void {
        if (catchingUp) catchUp(Infinity)
        const next = rows.map(e => ({ id: e.id, key: e.key }))
        const plan = Logic.centerSync(synced, slots, next, expanded, listed(), mapped ? list.standing() : null, Object.keys(births).map(Number))
        const known = synced.map(r => r.id)
        fill(plan.opening)
        list.letGo(plan.places)
        if (plan.changed) list.letGo(plan.from)
        synced = next
        slots = plan.slots
        const born = Object.create(null)
        for (const id in births) if (id in plan.places && plan.places[id].slot.shown) born[id] = births[id]
        if (plan.late.length > 0) {
            const birth = birthType.createObject(center, { ids: plan.late })
            for (const id of plan.late) born[id] = birth
        }
        births = born
        if (plan.changed) {
            places = plan.from
            list.hold(listed().map(id => plan.stable[id]))
        }
        relist(lacking ? plan.list.filter(id => list.built(id) || !known.includes(id)) : plan.list)
        places = plan.places
        if (plan.changed) list.repin()
        // one that hid before it had its card may be back.
        making = true
    }
    // rows that have closed go.
    function prune(): void {
        const standing = list.standing()
        relist(listed().filter(id => places[id]?.slot.shown || standing.includes(id)))
    }
    // a test harness's scroll.
    function scrollTo(y: real): void { list.contentY = list.originY - list.topMargin + y }
    function setExpanded(key: string, open: bool): void {
        const next = Object.assign(Object.create(null), expanded)
        if (open) next[key] = true
        else delete next[key]
        expanded = next
        Logic.recordEvent("notification.group", "interactive", "succeeded", 0, { surface: "center", action: open ? "expand" : "collapse", itemCount: history.entries.filter(e => e.key === key).length })
    }

    Item {
        id: stage
        anchors.fill: parent
        opacity: center.revealed ? 1 : 0
        focus: true
        Keys.onEscapePressed: {
            center.escaping = true
            center.closeRequested()
            center.escaping = false
        }

        // a tap outside the cards closes: left of the column, or below its list.
        TapHandler {
            onTapped: (point) => {
                if (motion.swipe.phase === "cancelled") return
                const p = point.position
                if (p.x < column.x || p.y > column.y + list.y + list.height + Design.Theme.t.space2) center.closeRequested()
            }
        }

        // the edge blur and veil, right `band` px only, below the bar's
        // strip (the bar draws this band there itself). drawn once into
        // `blurred`, which paints it and is what the cards refract, so they
        // sit on the softened backdrop as macOS's do (one pass, one blit).
        // where niri blurs, nothing paints it and it is the cards' alone: the
        // capture has neither niri's blur nor the veil in it, so they refract
        // each once.
        ShaderEffect {
            id: edgeBlur
            readonly property Item texture: snapshot.texture
            // on whole physical px, past the window's edges by a part of one
            // if need be, so `blurred` is drawn 1:1: a blit between two
            // pixels would smear the dither.
            readonly property real grid: snapshot.pixelRatio
            x: Math.floor((center.width - center.band) * grid) / grid
            y: Math.floor(center.paintInset * grid) / grid
            width: Math.ceil((center.width - x) * grid) / grid
            height: Math.ceil((center.height - y) * grid) / grid
            visible: texture !== null && center.progress > 0.001 && (!center.niriBlurs || center.lensed)
            readonly property size size: Qt.size(width, height)
            readonly property point origin: Qt.point(x, y)
            readonly property size backdropSize: Qt.size(snapshot.width, snapshot.height)
            readonly property real band: width
            // a drag back fades the backdrop with the column.
            readonly property real progress: center.edgeProgress
            readonly property real blurMax: Logic.edgeBlurMax
            readonly property real veilMax: Logic.edgeVeilMax
            readonly property real texelScale: snapshot.pixelRatio
            // the bar's top band too while it shows (Bar.qml): the center
            // covers the fade below the bar's strip, which niri hides from its
            // capture, so it redraws the bar's blur there, not the raw window.
            readonly property real topBand: Logic.barBand(Design.Theme.t.barHeight) * center.barFade
            readonly property real topBlurMax: Logic.barBlurMax
            readonly property real topVeilMax: Logic.barVeilMax
            readonly property real seamFade: center.barShown && center.barVeiled ? Logic.barFadePast : 0
            readonly property point under: Qt.point(0, 0)
            // the right-hand corner cutouts stay black over it.
            readonly property real cornerRadius: Design.Theme.t.screenCornerRadius
            readonly property Item source: texture
            readonly property real sourceScaleX: snapshot.sourceScaleX
            readonly property real sourceScaleY: snapshot.sourceScaleY
            fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeblur.frag.qsb")
        }
        ShaderEffectSource {
            id: blurred
            x: edgeBlur.x
            y: edgeBlur.y
            width: edgeBlur.width
            height: edgeBlur.height
            visible: edgeBlur.visible && !center.niriBlurs
            sourceItem: edgeBlur.visible ? edgeBlur : null
            hideSource: true
            live: true
            textureSize: Qt.size(Math.round(width * edgeBlur.grid), Math.round(height * edgeBlur.grid))
        }
        // what the cards refract: the softened band, or the black face.
        readonly property Item cardBackdrop: snapshot.texture ? blurred : null
        // over niri's blur, and the black fallback (no capture by the deadline):
        // the veil alone, without a sampler (primitives/shaders/edgeveil.frag),
        // and under a veiled bar the same seam as edgeBlur, where niri mixes the
        // window and the blur, and the window is all there is in the fallback
        // (center.ts seamFallback).
        ShaderEffect {
            id: veil
            x: edgeBlur.x
            y: center.niriBlurs ? 0 : edgeBlur.y
            width: edgeBlur.width
            height: Math.ceil((center.height - y) * edgeBlur.grid) / edgeBlur.grid
            visible: (center.niriBlurs || snapshot.texture === null) && center.progress > 0.001
            readonly property size size: Qt.size(width, height)
            readonly property point origin: Qt.point(x, y)
            readonly property size backdropSize: Qt.size(center.width, center.height)
            readonly property real band: width
            readonly property real progress: edgeBlur.progress
            readonly property real veilMax: Logic.edgeVeilMax
            readonly property real texelScale: snapshot.pixelRatio
            // the bar's band only matters under its veil.
            readonly property real topBand: center.barBlurred || edgeBlur.seamFade > 0 ? edgeBlur.topBand : 0
            readonly property real topVeilMax: Logic.barVeilMax
            // translucent: the corners show through, and would be drawn twice.
            readonly property real cornerRadius: 0
            readonly property real seamFade: center.niriBlurs ? center.seamEnd - center.seamTop : edgeBlur.seamFade
            readonly property real seamTop: center.niriBlurs ? center.seamTop : y
            // the bar's own veil is there as well.
            readonly property real besides: center.niriBlurs ? 1 : 0
            readonly property real handoffBelow: 0
            readonly property real handoffBand: 0
            fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeveil.frag.qsb")
        }

        Primitives.Fingers {
            id: fingers
            anchors.fill: parent
            z: 1
            showing: center.mapped
            onReset: {
                motion.cleared()
                watch.reset()
            }
            onLifted: (released) => {
                motion.lifted()
                watch.lifted(released)
            }
            onMoved: (x, y, velocity, id) => {
                watch.moved(x, y)
                motion.moved(x, y, id)
            }
            onLanded: (x, y, device, id) => {
                watch.landed(x, y)
                motion.landed(x, y, id)
            }
        }

        // the column: title row, then the cards. slides from the bezel.
        Primitives.Arriving {
            id: column
            slide: motion
            edge: Item.Right
            // a touch that is down stays with the window past the mask: closing,
            // a held button lets go.
            enabled: center.usable
            x: center.width - center.columnWidth + motion.offset
            y: center.topInset
            width: center.columnWidth
            height: center.height - center.topInset

            // a swipe back toward the bezel closes; the list keeps vertical
            // drags.
            Primitives.SlideDrag { slide: motion }

            Item {
                id: titleRow
                x: center.sideGap
                y: Design.Theme.t.space2
                width: center.popupWidth
                height: center.titleHeight

                Primitives.T {
                    anchors.left: parent.left
                    anchors.leftMargin: 4
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Notification Center"
                    size: "title"
                    ink: Design.Theme.t.glassInk
                }
                CircleButton {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    visible: center.rows.length > 0
                    onClicked: center.history.clearAll()
                }
            }

            Primitives.T {
                anchors.horizontalCenter: parent.horizontalCenter
                y: titleRow.y + titleRow.height + 48
                visible: center.rows.length === 0
                text: "no notifications"
                tone: "muted"
                ink: Design.Theme.t.glassInk
            }

            ListView {
                id: list
                objectName: "centerList"
                // not by opacity: the ScrollEdge would still draw it, and it
                // would take input. while mapped this only turns on, so no
                // finger is on it when it does.
                visible: center.glassFresh
                enabled: visible
                readonly property real inset: 10
                x: center.sideGap - inset
                y: titleRow.y + titleRow.height - topMargin
                width: center.popupWidth + inset
                height: Math.min(contentHeight + topMargin, column.height - y - Design.Theme.t.space4)
                topMargin: inset
                model: rowModel
                spacing: 0
                interactive: contentHeight + topMargin > height + 0.5
                Primitives.Overscroll { id: past; target: list }
                readonly property real headerBottom: topMargin

                function blurRows(): var {
                    const out = []
                    // at the top nothing recedes, and reading every row here would
                    // run this again for each one that moves.
                    if (contentY <= start) return out
                    void count
                    for (const child of contentItem.children) {
                        const r = child.recession
                        if (!r || r.retired || !(r.blur > 0.02)) continue
                        out.push({ top: child.span.top, bottom: child.span.bottom, radius: r.blur })
                    }
                    return out.sort((a, b) => b.radius - a.radius).slice(0, 2)
                }

                // keep what's visible still while rows arrive and leave
                // (stack.ts scrollAnchor, as NotificationPopups.qml): pin
                // the first row that stays at its offset under contentY. at
                // the top nothing is pinned, so arrivals show at the top. a
                // finger or a flick owns contentY while it moves.
                readonly property real start: originY - topMargin
                readonly property real end: originY + contentHeight + bottomMargin - height
                property int anchorId: 0
                property real anchorOffset: 0
                property bool pinning: false
                // contentY when the anchor was last taken or applied. qt
                // refills delegates inside contentY's setter, so a scroll's
                // contentHeightChanged reaches repin before contentYChanged
                // reaches capture: a contentY repin didn't set is a scroll.
                property real anchoredAt: 0
                readonly property bool userMoving: moving || dragging || flicking
                function rowItems(): var {
                    const out = []
                    for (let i = 0; i < count; i++) out.push(itemAtIndex(i))
                    return out
                }
                function measured(items): var {
                    return items.map(it => it ? { y: it.y, h: it.height } : { y: -1e9, h: 0 })
                }
                function built(id: int): bool { return rowItems().some(it => it && it.eid === id) }
                // the rows that take up room.
                function standing(): var {
                    return rowItems().filter(it => it && it.height > 0).map(it => it.eid)
                }
                // an opening row that turns to another height leaves the others.
                function letGo(places): void {
                    for (const it of rowItems()) {
                        if (it && it.birth && !Logic.samePlace(it.place, places[it.eid])) it.letGo()
                    }
                }
                function capture(): void {
                    if (pinning || !center.mapped) return
                    const items = rowItems()
                    const a = Logic.scrollAnchor(measured(items), contentY, start, i => !items[i] || !items[i].modelData || items[i].height <= 0)
                    anchorId = a ? items[a.index].eid : 0
                    anchorOffset = a ? a.offset : 0
                    anchoredAt = contentY
                }
                // before the model changes: re-take the anchor among the
                // rows that hold still (`stable`, per row now: center.ts
                // holdStable). a group pulled to the top or collapsing
                // can't hold: the next row that stays does.
                function hold(stable): void {
                    if (pinning || userMoving) return
                    const items = rowItems()
                    const a = Logic.scrollAnchor(measured(items), contentY, start, i => !items[i] || !stable[i] || items[i].height <= 0)
                    anchorId = a ? items[a.index].eid : 0
                    anchorOffset = a ? a.offset : 0
                    anchoredAt = contentY
                }
                function repin(): void {
                    // the end it was held to may have been a passing guess.
                    if (pinning) astray = true
                    if (pinning || userMoving) return
                    if (Math.abs(contentY - anchoredAt) > 0.01) {
                        capture()
                        return
                    }
                    // read here: in contentHeight's handler `end` is still the old one.
                    const top = originY - topMargin, bottom = top + topMargin + contentHeight + bottomMargin - height
                    let y = top
                    if (anchorId !== 0) {
                        const item = rowItems().find(it => it && it.eid === anchorId)
                        y = item ? Logic.anchoredY(item.y, anchorOffset, top, bottom)
                            : Math.max(top, Math.min(contentY, Math.max(top, bottom)))
                    }
                    if (Math.abs(y - contentY) < 0.01) return
                    pinning = true
                    contentY = y
                    // qt may have put it on a whole pixel.
                    anchoredAt = contentY
                    pinning = false
                }
                onContentYChanged: capture()
                onMovementEnded: capture()
                onFlickEnded: capture()
                // a row is placed inside qt's walk over them (layoutVisibleItems),
                // and a scroll frees the rows it takes out of view, even the
                // one being placed: what moves the anchor is followed after
                // the layout, before its frame is drawn.
                property bool astray: false
                Connections {
                    target: list.Window.window
                    enabled: list.astray
                    function onAfterAnimating(): void {
                        list.astray = false
                        list.repin()
                    }
                }
                onContentHeightChanged: repin()
                onOriginYChanged: repin()
                onHeightChanged: {
                    repin()
                    // unmapped, no frame fills the room it grew: the last cards
                    // would be built, and grow, as the center opens.
                    if (!center.mapped) Qt.callLater(list.forceLayout)
                }

                delegate: Item {
                    id: row
                    required property int eid
                    required property int index
                    readonly property var modelData: center.byId[eid] ?? null
                    onYChanged: if (eid === list.anchorId) list.astray = true
                    readonly property var place: center.places[eid] ?? Logic.plainPlace
                    readonly property var slot: place.slot
                    readonly property bool shown: slot.shown
                    readonly property bool fronting: slot.collapsed && slot.pos === 0
                    readonly property real headerHeight: slot.header ? 36 : 0
                    property Item card: null
                    // whether its glass and its card are due.
                    property bool glazed: false
                    property bool wanted: false
                    property real measured: 0
                    property bool made: false
                    readonly property real cardHeight: card ? card.implicitHeight : measured
                    onFrontingChanged: if (fronting) glazed = wanted = true
                    readonly property real peekHeight: fronting ? Logic.peekReserve(slot.size, center.popupWidth) : 0
                    readonly property real contentH: shown ? headerHeight + cardHeight + peekHeight : 0
                    readonly property real gap: shown && place.spaced ? center.cardGap : 0
                    readonly property real inset: list.inset
                    // the live notice while its popup holds it (actions work), else the snapshot.
                    readonly property var notice: modelData ? (modelData.live || modelData) : ({ summary: "", body: "", appName: "" })

                    width: list.width
                    height: (contentH + gap) * (birth ? birth.grown : 1)
                    onHeightChanged: if (height <= 0 && !shown) Qt.callLater(center.prune)
                    visible: shown
                    property var birth: center.births[eid] ?? null
                    function letGo(): void {
                        // before its height changes, or it would jump there.
                        grow.enabled = true
                        birth = null
                    }
                    // its height counts at once: the list builds until it is full.
                    Component.onCompleted: {
                        // its own from here on.
                        if (birth) birth = center.births[eid]
                        if (center.bare) measured = center.measure(notice)
                        else glazed = wanted = true
                        made = true
                    }
                    Behavior on height { id: grow; enabled: row.made && !row.birth; NumberAnimation { duration: 150; easing.type: Easing.OutQuint } }

                    readonly property real viewY: y - list.contentY + past.offset
                    readonly property var recession: Logic.recede(viewY, contentH, gap, list.headerBottom)
                    readonly property var span: Logic.visibleSpan(recession, viewY, contentH, gap)
                    z: index

                    Repeater {
                        model: row.fronting ? Logic.peekFaces(row.slot.size, center.popupWidth, row.cardHeight) : []
                        Primitives.LiquidGlass {
                            required property var modelData
                            readonly property var r: Logic.recedeRect({ x: row.inset + modelData.x, y: row.headerHeight + modelData.y, width: modelData.width, height: modelData.height }, row.recession, row.viewY, row.width)
                            x: r.x - center.spill
                            y: r.y - center.spill
                            width: r.width + center.spill * 2
                            height: r.height + center.spill * 2
                            visible: !row.recession.retired
                            opacity: modelData.opacity * row.recession.opacity
                            spec: center.spec
                            backdrop: stage.cardBackdrop
                            tint: "clear"
                            metrics: Logic.resolveFrame({ radius: center.cardRadius * modelData.scale * row.recession.scale, padding: 0, border: 0, margin: 0, mask: Logic.allCorners, fit: "nested", outer: null, width: r.width, height: r.height })
                        }
                    }
                    Loader {
                        active: row.glazed
                        sourceComponent: Primitives.LiquidGlass {
                            readonly property var r: Logic.recedeRect({ x: row.inset, y: row.headerHeight, width: center.popupWidth, height: row.cardHeight }, row.recession, row.viewY, row.width)
                            x: r.x - center.spill
                            y: r.y - center.spill
                            width: r.width + center.spill * 2
                            height: Math.max(0, Math.min(r.height, row.span.bottom - row.viewY - r.y)) + center.spill * 2
                            visible: row.shown && !row.recession.retired && height > center.spill * 2 + 1
                            opacity: row.recession.opacity
                            spec: center.spec
                            backdrop: stage.cardBackdrop
                            tint: "clear"
                            metrics: Logic.resolveFrame({ radius: center.cardRadius * row.recession.scale, padding: 0, border: 0, margin: 0, mask: Logic.allCorners, fit: "nested", outer: null, width: r.width, height: r.height })
                        }
                    }

                    Item {
                        id: face
                        width: parent.width
                        height: row.recession.resting ? row.height : (row.span.bottom - row.span.top) / row.recession.scale
                        clip: !row.recession.resting
                        visible: row.shown && !row.recession.retired
                        opacity: row.recession.opacity
                        transform: [
                            Scale {
                                origin.x: face.width / 2
                                origin.y: 0
                                xScale: row.recession.scale
                                yScale: row.recession.scale
                            },
                            Translate { y: row.recession.top - row.viewY }
                        ]

                        // an expanded group's header: app · show less · ×.
                        Loader {
                            x: row.inset
                            width: center.popupWidth
                            height: row.headerHeight
                            active: row.slot.header
                            enabled: row.recession.resting
                            sourceComponent: Item {
                                Primitives.T {
                                    anchors.left: parent.left
                                    anchors.leftMargin: 4
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: (row.modelData && row.modelData.appName) || row.slot.key.replace(/^[a-z]+:/, "")
                                    size: "headline"
                                    ink: Design.Theme.t.glassInk
                                    elide: Text.ElideRight
                                    width: parent.width - 150
                                }
                                Row {
                                    anchors.right: parent.right
                                    anchors.verticalCenter: parent.verticalCenter
                                    spacing: 6
                                    Rectangle {
                                        implicitWidth: lessText.implicitWidth + 20
                                        implicitHeight: 24
                                        radius: 12
                                        color: lessMouse.pressed ? Qt.rgba(1, 1, 1, 0.3) : lessMouse.containsMouse ? Qt.rgba(1, 1, 1, 0.24) : Qt.rgba(1, 1, 1, 0.16)
                                        border.color: Qt.rgba(1, 1, 1, 0.12)
                                        Primitives.T {
                                            id: lessText
                                            anchors.centerIn: parent
                                            text: "show less"
                                            size: "footnote"
                                            ink: Design.Theme.t.glassInk
                                        }
                                        MouseArea {
                                            id: lessMouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: center.setExpanded(row.slot.key, false)
                                        }
                                    }
                                    CircleButton { onClicked: center.history.dismissGroup(row.slot.key) }
                                }
                            }
                        }

                        Loader {
                            x: row.inset
                            y: row.headerHeight
                            width: center.popupWidth
                            height: row.cardHeight
                            active: row.wanted
                            onLoaded: {
                                item.settle()
                                row.card = item
                            }
                            sourceComponent: NotificationItem {
                                notification: row.notice
                                time: row.modelData ? row.modelData.time : ""
                                groupSize: row.fronting ? row.slot.size : 1
                                iconActive: row.shown
                                enabled: row.shown && row.recession.resting && center.isOpen
                                onDismissed: if (row.modelData) center.history.dismiss(row.modelData.id)
                                onActivated: if (row.fronting) center.setExpanded(row.slot.key, true)
                            }
                        }
                    }
                }
            }

            // rows blur and fade past the bare edges while more is hidden there.
            Primitives.ScrollEdge {
                z: 1
                target: list
                bandTop: 32
                bandBottom: 32
                rows: list.blurRows()
            }
        }
    }

    component CircleButton: Rectangle {
        signal clicked()
        implicitWidth: 24
        implicitHeight: 24
        radius: 12
        color: mouse.pressed ? Qt.rgba(1, 1, 1, 0.3) : mouse.containsMouse ? Qt.rgba(1, 1, 1, 0.24) : Qt.rgba(1, 1, 1, 0.16)
        border.color: Qt.rgba(1, 1, 1, 0.12)
        Symbols.Symbol {
            anchors.centerIn: parent
            implicitWidth: 10
            implicitHeight: 10
            name: "xmark"
            pointSize: 8
            color: Design.Theme.t.glassInk.fg
        }
        MouseArea {
            id: mouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: parent.clicked()
        }
    }
}
