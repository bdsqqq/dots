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
// the column slides on one Fluid, which a drag takes over and releases with
// its velocity; the cards materialize as it
// lands. the backdrop is one ShaderEffect over the live capture's mipmapped
// texture, only as wide as the band.
//
// TODO: widgets below the notifications (calendar, batteries, reminders in
// the refs) are out of scope for now.
//
// @prop isOpen - controlled by the shell
// @prop history - the shell's NotificationHistory
// @prop topInset - px to keep clear at the top (the bar), 0 for none
// @signal closeRequested - Escape, a tap outside, or a swipe back
// @signal unmapped - the window left the screen (the shell's settle waits for it)
// @fn pullTo(at, since) - the edge strip's finger has the column at `at` (0..1,
//   the finger down since `since` ms). may come before the shell opens it:
//   nothing is drawn until the first capture (GlassBackdrop `revealed`), then
//   the column catches up with the finger. input and focus wait for the end
// @fn pullEnd(open, velocity) - it let go, at `velocity` (positions/s) if it
//   opens; to close, the shell drops isOpen first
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
    required property QtObject history
    property real topInset: 0
    // the bar shows above this output: the center leaves its strip to it (no
    // paint, no input there) and carries the bar's fade below it.
    readonly property bool barShown: topInset > 0
    // the bar is a veil over a live fullscreen window on this output (Bar.qml
    // edgeveil.frag): the center's blur fades in below its strip (center.ts
    // seamWeight) instead of stepping from live pixels to captured blur.
    property bool barVeiled: false
    // this center draws that seam now: the bar leaves its band below the
    // strip to it (Bar.qml centerSeam), so neither darkens it twice.
    readonly property bool seamShown: barShown && barVeiled && snapshot.revealed && progress > 0.001
    // the right band's strength, for the bar's strip: the center neither
    // paints nor takes input there (the bar's clock and taps stay live), so
    // the bar draws this band under its own content (Bar.qml centerBand).
    readonly property real edgeProgress: progress

    signal closeRequested()
    // the exit has played and the window left: the shell settles after this.
    signal unmapped()

    readonly property int popupWidth: 320
    readonly property int sideGap: Design.Theme.t.space4
    readonly property int columnWidth: popupWidth + sideGap * 2
    readonly property int cardRadius: Design.Theme.t.cardRadius
    readonly property int cardGap: Design.Theme.t.space2
    readonly property real titleHeight: 44
    readonly property var spec: Design.Theme.t.liquidGlass
    readonly property real spill: spec.spill
    readonly property real band: Logic.edgeBand(width, columnWidth)

    // mapped from open until the close has played out.
    property bool mapped: false
    // the edge strip's finger, or null.
    property var pull: null
    // the velocity (positions/s) of a pull let go before the reveal, for then.
    property real flung: 0
    // takes input and focus: not under a finger, nor while nothing is drawn.
    readonly property bool usable: isOpen && pull === null && snapshot.revealed
    readonly property alias position: motion.position
    function pullTo(at: real, since: real): void {
        pull = { at: at, since: since }
        if (isOpen) materialize()
    }
    function pullEnd(open: bool, velocity: real): void {
        if (pull === null) return
        pull = null
        if (!open) return
        if (motion.held) motion.to(1, Design.Theme.t.fluidRelease)
        else flung = Math.max(0, velocity)
    }
    onIsOpenChanged: {
        if (!isOpen) {
            pull = null
            flung = 0
        }
        if (isOpen) {
            // reopened mid-exit it turns around as it was, scroll and all.
            if (!mapped) {
                mapped = true
                // each opening starts at the newest, like macOS.
                list.positionViewAtBeginning()
                // positionViewAtBeginning lands at 0, not past the top margin.
                list.contentY = list.start
            }
            materialize()
            return
        }
        // a finger still down doesn't carry over into a reopening.
        stage.swipe = Logic.swipeCancel(stage.swipe)
        if (snapshot.revealed) {
            motion.to(0)
        } else {
            // never revealed: nothing to play out. snap(0) from rest at 0
            // emits no rested(), so unmap here (or the capture stays on).
            motion.snap(0)
            if (mapped) unmap()
        }
    }
    function materialize(): void {
        if (!isOpen || !snapshot.revealed) return
        if (pull !== null) {
            if (!motion.held) motion.grab(pull.since, pull.at)
            motion.drag(pull.at)
            return
        }
        if (flung > 0) {
            motion.velocity = flung
            flung = 0
            motion.to(1, Design.Theme.t.fluidRelease)
            return
        }
        motion.to(1)
    }
    Connections {
        target: snapshot
        // revealed without a capture, the first showing doesn't animate. only
        // here: a reopening mid-exit turns around, capture or not.
        function onRevealedChanged(): void {
            center.materialize()
            if (center.isOpen && center.pull === null && snapshot.revealed && snapshot.timedOut && !snapshot.texture) motion.snap(1)
        }
    }
    // 0 out past the bezel, 1 home: open, close and the swipe all move this.
    Primitives.Fluid {
        id: motion
        onRested: (at) => { if (at <= 0 && !center.isOpen && center.mapped) center.unmap() }
    }
    readonly property real progress: motion.progress
    // the shell's settle watchdog: drop a close that never finished.
    function forceUnmap(): void {
        if (!mapped || isOpen) return
        motion.snap(0)
        if (mapped) unmap()
    }
    function unmap(): void {
        mapped = false
        expanded = Object.create(null)
        center.unmapped()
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
    WlrLayershell.keyboardFocus: usable ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None

    // closing: input drops at once, the exit plays under it.
    // the bar's strip stays the bar's: taps there reach it.
    mask: Region {
        item: center.usable ? stage : emptyMask
        Region {
            width: center.width
            height: center.topInset
            intersection: Intersection.Subtract
        }
    }
    Item { id: emptyMask; width: 0; height: 0 }

    Primitives.GlassBackdrop {
        id: snapshot
        screen: center.screen
        mapped: center.visible
        mipmap: true
    }

    // the history in display order (groups contiguous at their newest), and
    // which groups the user opened; forgotten on close.
    property var expanded: Object.create(null)
    readonly property var rows: {
        const entries = history ? history.entries : []
        const order = Logic.centerOrder(entries.map(e => e.key))
        return order.map(i => entries[i])
    }
    readonly property var slots: Logic.groupSlots(rows.map(e => e.key), expanded)
    // rows by id, for the delegates (an entry's detach updates in place).
    readonly property var byId: {
        const out = Object.create(null)
        for (const e of rows) out[e.id] = e
        return out
    }

    // the list's model: one { eid } per row, mutated in place (center.ts
    // modelOps) so a dismissal or an arrival never resets the delegates or
    // the scroll; the rows that stay hold their viewport place (list.hold).
    ListModel { id: rowModel }
    onRowsChanged: syncModel()
    Component.onCompleted: syncModel()
    // each row's group key as last synced (id → key), for hold(): an
    // entry that left history still needs its key to judge the change.
    property var syncedKeys: Object.create(null)
    function syncModel(): void {
        const before = []
        for (let i = 0; i < rowModel.count; i++) before.push(rowModel.get(i).eid)
        const after = rows.map(e => e.id)
        const ops = Logic.modelOps(before, after)
        const next = rows.map(e => ({ id: e.id, key: e.key }))
        const keys = Object.create(null)
        for (const r of next) keys[r.id] = r.key
        const prior = before.map(id => ({ id: id, key: syncedKeys[id] ?? "" }))
        syncedKeys = keys
        if (ops.length === 0) return
        list.hold(Logic.holdStable(prior, next, expanded))
        for (const o of ops) {
            if (o.op === "remove") rowModel.remove(o.at)
            else if (o.op === "insert") rowModel.insert(o.at, { eid: o.id })
            else rowModel.move(o.from, o.to, 1)
        }
        list.forceLayout()
        list.repin()
    }
    readonly property int lastShown: {
        for (let i = slots.length - 1; i >= 0; i--) if (slots[i].shown) return i
        return -1
    }
    // a test harness's scroll.
    function scrollTo(y: real): void { list.contentY = list.originY - list.topMargin + y }
    function setExpanded(key: string, open: bool): void {
        const next = Object.assign(Object.create(null), expanded)
        if (open) next[key] = true
        else delete next[key]
        expanded = next
    }

    Item {
        id: stage
        anchors.fill: parent
        opacity: snapshot.revealed ? 1 : 0
        focus: true
        Keys.onEscapePressed: center.closeRequested()

        // the finger sequence on this window (fluid.ts SwipePhase): the
        // column's drag and the tap outside both ask it.
        property var swipe: Logic.noSwipe

        // a tap outside the cards closes: left of the column, or below its list.
        TapHandler {
            onTapped: (point) => {
                if (stage.swipe.phase === "cancelled") return
                const p = point.position
                if (p.x < column.x || p.y > column.y + list.y + list.height + Design.Theme.t.space2) center.closeRequested()
            }
        }

        // the edge blur and veil, right `band` px only, below the bar's
        // strip (the bar draws this band there itself). drawn once into
        // `blurred`, which paints it and is what the cards refract, so they
        // sit on the softened backdrop as macOS's do (one pass, one blit).
        ShaderEffect {
            id: edgeBlur
            readonly property Item texture: snapshot.texture
            x: center.width - width
            y: center.topInset
            width: center.band
            height: center.height - center.topInset
            visible: texture !== null && center.progress > 0.001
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
            readonly property real topBand: center.barShown ? Logic.barBand(Design.Theme.t.barHeight) : 0
            readonly property real topBlurMax: Logic.barBlurMax
            readonly property real topVeilMax: Logic.barVeilMax
            readonly property real seamFade: center.barShown && center.barVeiled ? Logic.barFadePast : 0
            // the right-hand corner cutouts stay black over it.
            readonly property real cornerRadius: Design.Theme.t.screenCornerRadius
            readonly property Item source: texture
            fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeblur.frag.qsb")
        }
        ShaderEffectSource {
            id: blurred
            x: edgeBlur.x
            y: edgeBlur.y
            width: edgeBlur.width
            height: edgeBlur.height
            visible: edgeBlur.visible
            sourceItem: edgeBlur.visible ? edgeBlur : null
            hideSource: true
            live: true
            textureSize: Qt.size(Math.ceil(width * snapshot.pixelRatio), Math.ceil(height * snapshot.pixelRatio))
        }
        // what the cards refract: the softened band, or the black face.
        readonly property Item cardBackdrop: snapshot.texture ? blurred : null
        // the black fallback (no capture by the deadline): the veil alone,
        // without a sampler (primitives/shaders/edgeveil.frag), and under a
        // veiled bar the same seam as edgeBlur with the window for the blur
        // (center.ts seamFallback).
        ShaderEffect {
            x: edgeBlur.x
            y: edgeBlur.y
            width: edgeBlur.width
            height: edgeBlur.height
            visible: snapshot.texture === null && center.progress > 0.001
            readonly property size size: edgeBlur.size
            readonly property point origin: edgeBlur.origin
            readonly property size backdropSize: Qt.size(center.width, center.height)
            readonly property real band: width
            readonly property real progress: edgeBlur.progress
            readonly property real veilMax: Logic.edgeVeilMax
            readonly property real texelScale: 1
            // the bar's band only matters for the seam under its veil.
            readonly property real topBand: edgeBlur.seamFade > 0 ? edgeBlur.topBand : 0
            readonly property real topVeilMax: Logic.barVeilMax
            readonly property real cornerRadius: 0
            readonly property real seamFade: edgeBlur.seamFade
            readonly property real handoffBelow: 0
            readonly property real handoffBand: 0
            fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeveil.frag.qsb")
        }

        // counts stage.swipe's fingers, one PointHandler each: the drag and
        // tap handlers see one point, and after a second touch qt hands them
        // the finger that is left as if it were new, with a press position of
        // 0. on top, as a card or the list may accept a touch before it
        // reaches what is under them; it only watches, so they still get it.
        // remade on each showing, so none outlives its touch.
        Item {
            id: fingers
            anchors.fill: parent
            z: 1
            Instantiator {
                model: 10
                active: center.mapped
                onActiveChanged: stage.swipe = Logic.noSwipe
                delegate: PointHandler {
                    parent: fingers
                    onActiveChanged: {
                        if (!active) {
                            stage.swipe = Logic.swipeUp(stage.swipe)
                            return
                        }
                        stage.swipe = Logic.swipeDown(stage.swipe, point.scenePosition.x, Date.now())
                        // a second finger off the column leaves the drag its grab.
                        if (stage.swipe.phase === "cancelled" && motion.held) motion.to(1, Design.Theme.t.fluidRelease)
                    }
                }
            }
        }

        // the column: title row, then the cards. slides from the bezel.
        Item {
            id: column
            x: center.width - center.columnWidth + Logic.slideOffset(motion.position, center.columnWidth)
            y: center.topInset
            width: center.columnWidth
            height: center.height - center.topInset

            // a swipe back toward the bezel closes; the list keeps vertical
            // drags. this only recognises the drag and holds the grab: whether
            // it counts, and from where, is stage.swipe's.
            DragHandler {
                id: swiper
                target: null
                xAxis.enabled: true
                yAxis.enabled: false
                enabled: center.usable
                onCentroidChanged: if (active) follow()
                onActiveChanged: {
                    if (active) {
                        if (stage.swipe.phase !== "pressed") return
                        stage.swipe = Logic.swipeDrag(stage.swipe, centroid.scenePosition.x, motion.position, dragThreshold)
                        if (stage.swipe.phase !== "dragging") return
                        motion.grab(stage.swipe.t)
                        follow()
                    } else {
                        // a release reports its ungrab next, in this same
                        // event; what is still held after it was not let go.
                        Qt.callLater(swiper.abandon)
                    }
                }
                onGrabChanged: (transition, point) => {
                    if (transition === PointerDevice.CancelGrabExclusive) abandon()
                    else if (transition === PointerDevice.UngrabExclusive) {
                        if (point.state === EventPoint.Released) commit()
                        else abandon()
                    }
                }
                // held is false once an IPC close took it from the finger.
                readonly property bool dragging: stage.swipe.phase === "dragging" && motion.held
                function follow(): void {
                    if (!dragging) return
                    const x = centroid.scenePosition.x
                    const at = (dx) => Logic.dragPosition(stage.swipe.from, dx, center.columnWidth)
                    motion.drag(at(Logic.swipeShown(stage.swipe, x)), at(x - stage.swipe.x))
                }
                function commit(): void {
                    if (dragging && motion.release(Design.Theme.t.fluidRelease, 1 - Logic.centerDismiss) === 0) center.closeRequested()
                }
                function abandon(): void {
                    if (motion.held && !active) motion.to(1, Design.Theme.t.fluidRelease)
                }
            }

            Item {
                id: titleRow
                x: center.sideGap
                y: Design.Theme.t.space2
                width: center.popupWidth
                height: center.titleHeight
                opacity: Logic.cardProgress(center.progress)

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
                opacity: Logic.cardProgress(center.progress)
                text: "no notifications"
                tone: "muted"
                ink: Design.Theme.t.glassInk
            }

            ListView {
                id: list
                readonly property real inset: 10
                x: center.sideGap - inset
                y: titleRow.y + titleRow.height - topMargin
                width: center.popupWidth + inset
                height: Math.min(contentHeight + topMargin, column.height - y - Design.Theme.t.space4)
                topMargin: inset
                model: rowModel
                spacing: 0
                interactive: contentHeight + topMargin > height + 0.5
                boundsBehavior: Flickable.StopAtBounds
                readonly property real headerBottom: topMargin

                function blurRows(): var {
                    const out = []
                    void contentY; void count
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
                    if (pinning || userMoving) return
                    if (Math.abs(contentY - anchoredAt) > 0.01) {
                        capture()
                        return
                    }
                    let y = start
                    if (anchorId !== 0) {
                        const item = rowItems().find(it => it && it.eid === anchorId)
                        y = item ? Logic.anchoredY(item.y, anchorOffset, start, end)
                            : Math.max(start, Math.min(contentY, Math.max(start, end)))
                    }
                    if (Math.abs(y - contentY) < 0.01) return
                    pinning = true
                    contentY = y
                    anchoredAt = y
                    pinning = false
                }
                onContentYChanged: capture()
                onMovementEnded: capture()
                onFlickEnded: capture()
                onContentHeightChanged: repin()
                onOriginYChanged: repin()
                onHeightChanged: repin()

                delegate: Item {
                    id: row
                    required property int eid
                    required property int index
                    readonly property var modelData: center.byId[eid] ?? null
                    onYChanged: if (eid === list.anchorId) list.repin()
                    readonly property var slot: center.slots[index] ?? { key: "", pos: 0, size: 1, collapsed: false, shown: true, header: false }
                    readonly property bool shown: slot.shown
                    readonly property bool fronting: slot.collapsed && slot.pos === 0
                    readonly property real headerHeight: slot.header ? 36 : 0
                    readonly property real cardHeight: notifItem.implicitHeight
                    readonly property real peekHeight: fronting ? Logic.peekReserve(slot.size, center.popupWidth) : 0
                    readonly property real contentH: shown ? headerHeight + cardHeight + peekHeight : 0
                    readonly property real gap: shown && index < center.lastShown ? center.cardGap : 0
                    readonly property real inset: list.inset
                    // the live notice while its popup holds it (actions work), else the snapshot.
                    readonly property var notice: modelData ? (modelData.live || modelData) : ({ summary: "", body: "", appName: "" })

                    width: list.width
                    height: contentH + gap
                    visible: shown
                    Behavior on height { NumberAnimation { duration: 150; easing.type: Easing.OutQuint } }

                    readonly property real viewY: y - list.contentY
                    readonly property var recession: Logic.recede(viewY, contentH, gap, list.headerBottom)
                    readonly property var span: Logic.visibleSpan(recession, viewY, contentH, gap)
                    readonly property real materialize: Logic.cardProgress(center.progress)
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
                            progress: row.materialize
                            spec: center.spec
                            backdrop: stage.cardBackdrop
                            tint: "clear"
                            metrics: Logic.resolveFrame({ radius: center.cardRadius * modelData.scale * row.recession.scale, padding: 0, border: 0, margin: 0, mask: Logic.allCorners, fit: "nested", outer: null, width: r.width, height: r.height })
                        }
                    }
                    Primitives.LiquidGlass {
                        readonly property var r: Logic.recedeRect({ x: row.inset, y: row.headerHeight, width: center.popupWidth, height: row.cardHeight }, row.recession, row.viewY, row.width)
                        x: r.x - center.spill
                        y: r.y - center.spill
                        width: r.width + center.spill * 2
                        height: Math.max(0, Math.min(r.height, row.span.bottom - row.viewY - r.y)) + center.spill * 2
                        visible: row.shown && !row.recession.retired && height > center.spill * 2 + 1
                        opacity: row.recession.opacity
                        progress: row.materialize
                        spec: center.spec
                        backdrop: stage.cardBackdrop
                        tint: "clear"
                        metrics: Logic.resolveFrame({ radius: center.cardRadius * row.recession.scale, padding: 0, border: 0, margin: 0, mask: Logic.allCorners, fit: "nested", outer: null, width: r.width, height: r.height })
                    }

                    Item {
                        id: face
                        width: parent.width
                        height: row.recession.resting ? row.height : (row.span.bottom - row.span.top) / row.recession.scale
                        clip: !row.recession.resting
                        visible: row.shown && !row.recession.retired
                        opacity: row.recession.opacity * row.materialize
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
                        Item {
                            x: row.inset
                            width: center.popupWidth
                            height: row.headerHeight
                            visible: row.slot.header
                            enabled: row.recession.resting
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

                        NotificationItem {
                            id: notifItem
                            x: row.inset
                            y: row.headerHeight
                            width: center.popupWidth
                            height: row.cardHeight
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
