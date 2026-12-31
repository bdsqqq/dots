// NotificationPopups.qml
// the notification tray: a plain, unpainted surface that houses one glass
// card per notification, with gaps between them (docs/MATERIAL.md, "cards
// that recede"; macOS Notification Center). the surface has no glass, veil or
// bezel black, and no bar bridge: the cards float 8 under the bar and 8 from
// the right edge (or 16 from the bar and the left edge while the control
// center owns the right, see primitives/surfaces.ts).
//
// with two or more notices a title row ("notifications" + clear all) sits on
// the surface in flat light ink; cards scroll back under it (stack.ts
// recede, H = its bottom). same-app notices group: collapsed, the newest card
// fronts up to two blank peeking faces (stack.ts peekFaces); a tap on the
// front expands the group in place under a header ("app" · show less · ×).
// hover or a press reveals a card's × (top-left corner) and actions.
//
// each card paints its own LiquidGlass at its transformed rect (stack.ts
// recedeRect): a resting stack is a handful of static ShaderEffects, nothing
// animates or polls at idle. peeks are separate painters behind the front;
// packing them into one draw would union their outlines and erase the
// front's edge.
//
// while the launcher owns focus, or the left slot can't fit, notices park:
// unmapped, no mask, expiry paused, arrivals and the sender-close path
// still live. the shell parks the stack while it moves between slots, so each
// slot maps on its own fresh capture.
//
// the window maps with its first notification and unmaps after the last one
// has left; the backdrop is captured live while mapped
// (primitives/GlassBackdrop.qml), so the stack can change height over it.
//
// @prop topInset - the bar's height while it shows (it reserves no space),
//   else 0
// @prop mode - "right", "left" or "parked"; change it only through "parked",
//   never between two mapped slots
// @prop history - the shell's NotificationHistory (NotificationCenter.qml
//   lists it): every arrival is recorded there; an expiry keeps it, a
//   dismissal or the sender's close forgets it. it also remembers which live
//   notices are muted. null: no history
// @prop server - the shell's one NotificationServer (shell.qml): this lists
//   what it already tracks, then its arrivals. null: a test harness feeds
//   add() with stand-ins instead
// @prop reserve - another surface's bounds on the output (the volume OSD with
//   its shadow) or null: the stack stops short of it where they share columns
// @prop holes - what others take on this output (surfaces.ts Rect): cut out of its own
// @prop claims - read-only: what it takes, as rects on the output (primitives/Cover.qml)
// @prop quiet - do not disturb: true, false, or null while its saved state is
//   still being read (verticals/dnd.ts dndGate). it only decides who has a
//   row here (NotifWrapper `standing`), never who is closed: a notice without
//   one keeps its clock, its actions and its place in the center. asked again
//   when the sender updates it. turning it off pops nothing it muted

import QtQuick
import Quickshell
import Quickshell.Wayland
import Quickshell.Services.Notifications
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols
import "primitives/FrameLogic.js" as Logic
import "primitives/ScrollEdgeLogic.js" as EdgeLogic
import "verticals/Logic.js" as Verticals

PanelWindow {
    id: popup

    required screen
    property real topInset: 0
    property string mode: "right"
    property var reserve: null
    property var holes: []
    property QtObject history: null
    property var quiet: false
    // oldest first. a held notice takes its row late, so what came after it
    // and already shows goes back on top: rows stay in arrival order.
    onQuietChanged: {
        let late = false
        for (const uid of Object.keys(wrappers)) {
            const w = wrappers[uid]
            const shown = w.listed
            w.review()
            if (!w.listed) continue
            if (!shown) late = true
            else if (late) rekey(w, w.key)
        }
    }
    readonly property bool floating: mode === "left"
    readonly property bool parked: mode === "parked"
    property int popupWidth: 320
    // cards clear the bar and the side by this much.
    readonly property int edgeGap: floating ? Design.Theme.t.space4 : Design.Theme.t.space2
    readonly property int cardRadius: Design.Theme.t.cardRadius
    readonly property int cardGap: Design.Theme.t.space2
    property int wmGap: 8

    // cards slide in from and out to the screen edge they sit against.
    readonly property real slideFrom: floating ? -popupWidth : popupWidth
    property int enterDuration: 200
    property int exitDuration: 150

    readonly property var spec: Design.Theme.t.liquidGlass
    readonly property real spill: spec.spill
    // the window's top on the output: below every exclusive zone, plus topInset.
    readonly property real originY: screen.height - height
    // the cards' left edge in the window, and the column on the output.
    readonly property real cardX: floating ? edgeGap : spill
    readonly property real stackX: floating ? edgeGap : screen.width - edgeGap - popupWidth
    readonly property real stackTop: originY + edgeGap
    readonly property real stackLimit: screen.height - wmGap - spill
    // a reserve present when the window mapped stays honoured until it remaps:
    // the capture froze it there (primitives/surfaces.ts stackReserve).
    property var reserveAtMap: null
    onVisibleChanged: reserveAtMap = visible ? reserve : null
    readonly property var effectiveReserve: Logic.stackReserve(reserve, reserveAtMap)
    property int maxHeight: Logic.stackMaxHeight(stackX, stackTop, popupWidth, stackLimit, effectiveReserve, wmGap)

    property list<QtObject> notifications: []
    readonly property int notificationCount: notifications.length
    readonly property bool hasNotifications: notificationCount > 0
    // the title row: only once there's more than one notice to clear.
    readonly property bool titled: notificationCount >= 2
    readonly property real titleHeight: titled ? 40 : 0
    // mapped from the first arrival until the last exit has played out.
    property bool lingering: false
    // primitives/surfaces.ts lingerStep: an arrival or parking ends the
    // linger, or a parked stack emptied by its sender remaps empty on release.
    function stepLinger(event: string): void {
        const next = Logic.lingerStep(lingering, event, parked)
        lingering = next.lingering
        if (next.timer === "start") linger.restart()
        else linger.stop()
    }
    onHasNotificationsChanged: stepLinger(hasNotifications ? "arrive" : "empty")
    // parking mid-exit: nobody sees the rest, release now.
    onParkedChanged: if (parked) {
        stepLinger("park")
        for (const uid of Object.keys(wrappers)) if (wrappers[uid].removing) wrappers[uid].release()
    }
    Timer {
        id: linger
        interval: popup.exitDuration + 100
        onTriggered: popup.stepLinger("elapsed")
    }

    anchors {
        top: true
        bottom: true
        right: !floating
        left: floating
    }
    // the bar floats and reserves nothing (Bar.qml), so clear it by
    // topInset; still below any other exclusive zone (exclusiveZone 0).
    // topInset, and the volume OSD where that was up as the window mapped.
    margins.top: Logic.stackTop(stackX, topInset + edgeGap, popupWidth, Logic.osdNoticeRoom, reserveAtMap, wmGap) - edgeGap
    // what the volume OSD keeps clear of (primitives/osd.ts). not by stackTop:
    // the window gets its new height, so its place, later than the margin.
    readonly property var column: visible ? [Logic.noticeColumn(stackX, margins.top + edgeGap, popupWidth)] : []

    // room for the cards' shadows on the open side(s).
    implicitWidth: floating ? edgeGap + popupWidth + spill : spill + popupWidth + edgeGap
    implicitHeight: screen.height

    visible: Logic.noticeMapped(notificationCount, lingering, parked)
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-notifications"

    exclusiveZone: 0

    // input over what paints only: the title row and each card's visible
    // span with a square for its × (stack.ts hitRects); the gaps between
    // cards, the shadows and everything else pass through. one Region per
    // rect, from a pool that grows to the most rects seen (stack.ts
    // regionPool) and never drops a card; recomputed only when the layout or
    // the scroll changes.
    readonly property var hitRects: snapshot.revealed && hasNotifications
        ? Logic.cutRects(Logic.hitRects(notificationList.paintedSpans(), cardX, surface.y + notificationList.y, popupWidth, notificationList.height, 26,
            titled ? { x: cardX, y: surface.y, width: popupWidth, height: titleHeight } : null),
            holes.map(r => ({ x: r.x - snapshot.outputOrigin.x, y: r.y - originY, width: r.width, height: r.height })))
        : []
    // the window ends where the bar begins, and a card's × may reach past that.
    readonly property var claims: visible ? hitRects.map(r => {
        const top = Math.max(0, r.y)
        return { x: r.x + snapshot.outputOrigin.x, y: top + originY, width: r.width, height: Math.max(0, r.y + r.height - top) }
    }) : []
    component HitRegion: Region {
        required property int slot
        readonly property var r: popup.hitRects[slot] ?? null
        x: r ? r.x : 0
        y: r ? r.y : 0
        width: r ? r.width : 0
        height: r ? r.height : 0
    }
    mask: Region { id: hitMask }
    property int regionCount: 0
    onHitRectsChanged: {
        const next = Logic.regionPool(regionCount, hitRects.length)
        for (let i = regionCount; i < next; i++) hitMask.regions.push(hitRegion.createObject(hitMask, { slot: i }))
        regionCount = next
    }
    Component {
        id: hitRegion
        HitRegion {}
    }

    Primitives.GlassBackdrop {
        id: snapshot
        screen: popup.screen
        mapped: popup.visible
        glassColumn: popup.implicitWidth
        fromLeft: popup.floating
        // a lone card enters from its own edge. copy through its bottom,
        // not the list height (which is itself animated). a second wrapper,
        // even one mid-exit, restores the column on the same frame.
        copyBounds: {
            if (popup.wrapperCount !== 1 || popup.notificationCount !== 1) return null
            const row = notificationList.contentItem.children.find(i => i.modelData === popup.notifications[0] && "recession" in i)
            if (!row?.recession.resting || row.cardHeight < 34 || row.headerHeight || row.fronting) return null
            const bottom = popup.originY + surface.y + notificationList.y + row.viewY + row.cardHeight
            return Logic.inflate({ x: popup.stackX, y: 0, width: popup.popupWidth, height: bottom }, 80)
        }
        // the last exit keeps its wrapper. after release only the linger
        // timer needs the window; there is no glass left to refresh.
        active: popup.wrapperCount > 0
        // moves with the anchors, so the capture and the mask agree.
        outputOrigin: Qt.point(popup.floating ? 0 : popup.screen.width - popup.width, popup.originY)
    }

    component NotifWrapper: QtObject {
        id: wrapper
        // a Notification, or a stand-in with the same fields (a test harness).
        required property var notification
        // the row's key in rowModel.
        required property int uid
        // the group: the sender's desktop entry (stack.ts groupKey); the app
        // name is only its label.
        required property string key
        // arrival, for the card's corner.
        readonly property string time: Qt.formatTime(new Date(), "hh:mm")
        property bool removing: false
        property bool released: false
        // the server closed it (its `closed`): never call it again.
        property bool serverClosed: false
        // whether its row plays an exit; decided at removal (stack.ts exitPlays).
        property bool exitAnimated: false
        // its row's group slot when it left: an exit keeps its last look
        // while the list has already moved on (index −1).
        property var lastSlot: null
        // where a live notice shows: "shown" (a row here and the center),
        // "hushed" (the center only) or "held" (the center, until `quiet` is
        // known). closing it is `removing`, never this.
        property string standing: "held"
        // its exit stops painting: do not disturb came on halfway through it.
        property bool cut: false
        readonly property bool listed: standing === "shown"
        function isCritical(): bool {
            return !!notification && notification.urgency === NotificationUrgency.Critical
        }
        function ask(): void {
            if (removing) return
            const gate = Verticals.dndGate(popup.quiet, isCritical())
            const next = gate === "pop" ? "shown" : gate === "hush" ? "hushed" : "held"
            if (next === standing) return
            // no exit: the row may already hold a replacement's private text.
            if (listed) {
                notificationList.leaving(this)
                popup.dropRow(this)
            }
            standing = next
            if (popup.history) popup.history.setMuted(historyId, next === "hushed")
            if (listed) popup.addRow(this)
        }
        // ask again without a new arrival or update: a muted one stays muted.
        function review(): void {
            if (removing) {
                if (popup.quiet === true && !isCritical()) cut = true
                return
            }
            if (standing !== "hushed" || isCritical()) ask()
        }
        // its entry in the center's history (0: none).
        property int historyId: 0
        // the server object stays alive until this wrapper is released: an
        // exit still reads its text and actions after the close, and a
        // qsimage icon borrows its bytes (Quickshell Retainable). a test
        // harness's stand-ins are plain objects and skip it.
        readonly property RetainableLock retain: RetainableLock {
            object: popup.server ? wrapper.notification : null
            locked: true
        }

        // expiry lives here, not in the row's view: a ListView destroys rows
        // scrolled out of its cache, and that must never restart the clock.
        // parked, it holds and resumes with what was left (surfaces.ts
        // ExpiryClock), so handoffs never extend a notice.
        readonly property int expireMs: notification && notification.expireTimeout > 0 ? notification.expireTimeout : 5000
        // with or without a row: the center may be showing it.
        readonly property bool paused: popup.parked
        property var clock: null
        function syncExpiry(): void {
            const now = Date.now()
            if (!clock) clock = Logic.startExpiry(expireMs, now)
            clock = paused ? Logic.pauseExpiry(clock, now) : Logic.resumeExpiry(clock, now)
            const due = Logic.expiryDue(clock, now)
            if (due === null || removing) expiry.stop()
            else {
                expiry.interval = Math.max(1, due)
                expiry.restart()
            }
        }
        onPausedChanged: syncExpiry()
        Component.onCompleted: syncExpiry()
        readonly property Timer expiry: Timer {
            onTriggered: wrapper.leave("expired")
        }

        // the daemon closed it (an action on a nonresident one, the sender,
        // our own expire/dismiss re-entering): the row goes, no call back.
        readonly property Connections closedWatch: Connections {
            target: wrapper.notification
            ignoreUnknownSignals: true
            // expired by another screen's popups: the center keeps it.
            function onClosed(reason) {
                wrapper.serverClosed = true
                wrapper.leave(reason === NotificationCloseReason.Expired ? "expired" : "closed")
            }
            // a replacement (same id, updated in place; no new arrival):
            // fresh clock, and a new key if the sender changed.
            function onSummaryChanged() { wrapper.updated() }
            function onBodyChanged() { wrapper.updated() }
            function onExpireTimeoutChanged() { wrapper.updated() }
            function onDesktopEntryChanged() { wrapper.updated() }
            function onAppNameChanged() { wrapper.updated() }
            function onActionsChanged() { wrapper.updated() }
            function onHintsChanged() { wrapper.updated() }
            function onUrgencyChanged() { wrapper.updated() }
            // the server sets the image (and appIcon) apart from the rest.
            function onImageChanged() { wrapper.updated() }
            function onAppIconChanged() { wrapper.updated() }
        }
        // its standing is decided at once, by do not disturb as it is now: a
        // critical one turned normal must not draw a frame, and one muted here
        // must not pop if the switch goes off before the resync.
        function updated(): void {
            ask()
            resync.restart()
        }
        // one resync per replacement, after all its fields have landed.
        readonly property Timer resync: Timer {
            interval: 0
            onTriggered: wrapper.replaced()
        }
        function replaced(): void {
            if (removing || !notification) return
            clock = null
            syncExpiry()
            if (popup.history) historyId = popup.history.record(notification)
            const next = Logic.groupKey(notification.desktopEntry, notification.appName, uid)
            if (next !== key) popup.rekey(this, next)
        }

        // leaving the stack: `reason` is "dismissed" (the user), "expired"
        // (the clock) or "closed" (the server). the server hears at most one
        // close (stack.ts leaveCall); the wrapper's release is separate.
        function leave(reason: string): void {
            if (removing) return
            removing = true
            expiry.stop()
            // the rows that stay hold still through the collapse, and an exit
            // nobody can see (a hidden group member, a parked stack) doesn't
            // hold the wrapper (stack.ts anchorHandoff, exitPlays).
            if (listed) {
                notificationList.leaving(this)
                exitAnimated = notificationList.exitShows(this)
                lastSlot = notificationList.slotOf(this)
            }
            // an expired notice stays in the center (as a snapshot: the
            // server is done with it); a dismissed or withdrawn one is gone.
            if (popup.history && historyId !== 0) {
                popup.history.setMuted(historyId, false)
                if (reason === "expired") popup.history.detach(historyId)
                else popup.history.forget(historyId)
            }
            const call = Logic.leaveCall(reason, serverClosed)
            // re-enters onClosed, which sees `removing` and returns.
            if (call && notification) {
                if (call === "dismiss") notification.dismiss()
                else notification.expire()
            }
            popup.dropRow(this)
            if (!exitAnimated) release()
        }
        function remove(): void { leave("dismissed") }

        // once per wrapper: at the end of an exit that shows, else at
        // removal. never calls the server.
        function release(): void {
            if (released) return
            released = true
            if (popup.history && historyId !== 0) popup.history.detach(historyId)
            delete popup.wrappers[uid]
            popup.wrapperCount = Object.keys(popup.wrappers).length
            destroy()
        }
    }

    // the list's model: one { uid } per row, mutated in place so an arrival
    // or a removal never resets the delegates or the scroll position.
    ListModel { id: rowModel }
    property var wrappers: Object.create(null)
    // live wrappers, for a test harness: equals notificationCount at rest,
    // plus the live ones without a row.
    property int wrapperCount: 0
    property int nextUid: 0

    function add(notification): void {
        const uid = nextUid++
        const key = Logic.groupKey(notification.desktopEntry, notification.appName, uid)
        const historyId = popup.history ? popup.history.idOf(notification) || popup.history.record(notification) : 0
        const muted = !!popup.history && popup.history.isMuted(historyId)
        const wrapper = wrapperComponent.createObject(popup, { notification: notification, uid: uid, key: key, historyId: historyId, standing: muted ? "hushed" : "held" })
        wrappers[uid] = wrapper
        wrapperCount = Object.keys(wrappers).length
        wrapper.review()
    }

    // a wrapper gets its row, newest first.
    function addRow(wrapper): void {
        popup.notifications = [wrapper, ...popup.notifications]
        place(wrapper.uid, wrapper.key, -1)
    }

    // one row out, not a new model: the list keeps its delegates and its
    // scroll (rowModel). a wrapper without a row has nothing to drop.
    function dropRow(wrapper): void {
        popup.notifications = popup.notifications.filter(n => n !== wrapper)
        for (let i = 0; i < rowModel.count; i++) {
            if (rowModel.get(i).uid === wrapper.uid) {
                rowModel.remove(i)
                break
            }
        }
        syncKeys()
    }

    // rows for `uid` at the top (inserted, or moved from `from`), with its
    // group's older rows pulled up behind it so groups stay contiguous. the
    // scroll anchor is handed to a row that keeps its place first.
    function place(uid: int, key: string, from: int): void {
        const before = []
        for (let i = 0; i < rowModel.count; i++) before.push(rowModel.get(i).key)
        notificationList.arriving(key, before, from)
        if (from < 0) rowModel.insert(0, { uid: uid, key: key })
        else {
            rowModel.setProperty(from, "key", key)
            if (from !== 0) rowModel.move(from, 0, 1)
        }
        const keys = []
        for (let i = 0; i < rowModel.count; i++) keys.push(rowModel.get(i).key)
        for (const m of Logic.regroupMoves(keys)) rowModel.move(m[0], m[1], 1)
        syncKeys()
    }

    // a replacement that changed its sender: it moves to its new group.
    function rekey(wrapper, key: string): void {
        wrapper.key = key
        for (let i = 0; i < rowModel.count; i++) {
            if (rowModel.get(i).uid === wrapper.uid) {
                place(wrapper.uid, key, i)
                return
            }
        }
    }

    // each row's group key, in list order, and which groups the user opened.
    property var keys: []
    property var expanded: Object.create(null)
    readonly property var slots: Logic.groupSlots(keys, expanded)
    readonly property int lastShown: {
        for (let i = slots.length - 1; i >= 0; i--) if (slots[i].shown) return i
        return -1
    }
    function syncKeys(): void {
        const k = []
        for (let i = 0; i < rowModel.count; i++) k.push(rowModel.get(i).key)
        keys = k
        // a group that dropped below two forgets it was open.
        const next = Object.create(null)
        for (const g of Object.keys(expanded)) if (k.filter(x => x === g).length > 1) next[g] = true
        if (Object.keys(next).length !== Object.keys(expanded).length) expanded = next
    }
    function dismissed(action: string, gone: int, had: int): void {
        Logic.recordEvent("notification.dismiss", "interactive", "succeeded", 0, { surface: "popups", action: action, changedCount: gone, itemCount: had })
    }
    function setExpanded(key: string, open: bool): void {
        const next = Object.assign(Object.create(null), expanded)
        if (open) next[key] = true
        else delete next[key]
        expanded = next
        Logic.recordEvent("notification.group", "interactive", "succeeded", 0, { surface: "popups", action: open ? "expand" : "collapse", itemCount: notifications.filter(n => n.key === key).length })
    }
    function dismissGroup(key: string): void {
        const had = notifications.length, gone = notifications.filter(n => n.key === key)
        for (const n of gone) n.leave("dismissed")
        dismissed("group", gone.length, had)
    }
    function clearAll(): void {
        const gone = notifications.slice()
        for (const n of gone) n.leave("dismissed")
        dismissed("all", gone.length, gone.length)
    }

    property var server: null
    Connections {
        target: popup.server
        function onNotification(notification) { popup.add(notification) }
    }
    // an output added later lists what is still live, muted ones aside. at
    // startup and on a reload nothing is tracked yet: that arrives above.
    // accepted: their clocks start over, and one the history has already
    // evicted is recorded again.
    Component.onCompleted: if (server) for (const n of server.trackedNotifications.values) add(n)

    Component {
        id: wrapperComponent
        NotifWrapper {}
    }

    Item {
        id: stage
        anchors.fill: parent
        // hidden, not invisible, while the snapshot is taken.
        opacity: snapshot.revealed ? 1 : 0

        // the column: title row, then the list. unpainted: only the cards
        // inside carry glass.
        Item {
            id: surface
            x: 0
            y: popup.edgeGap
            width: parent.width
            height: popup.titleHeight + Math.max(0, notificationList.height - notificationList.topMargin)

            // "notifications" and clear all, flat light ink on the surface.
            Item {
                id: titleRow
                x: popup.cardX
                width: popup.popupWidth
                height: popup.titleHeight
                visible: popup.titled
                opacity: popup.titled ? 1 : 0
                Behavior on opacity { NumberAnimation { duration: popup.enterDuration } }

                Primitives.T {
                    anchors.left: parent.left
                    anchors.leftMargin: 4
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.verticalCenterOffset: -2
                    text: "notifications"
                    size: "title"
                    ink: Design.Theme.t.glassInk
                }
                CircleButton {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.verticalCenterOffset: -2
                    onClicked: popup.clearAll()
                }
            }

            // flicks only on overflow; rows recede under the title row. the
            // list starts `topMargin` above the first card, so the × hanging
            // off a card's corner stays inside it.
            ListView {
                id: notificationList
                x: popup.cardX - inset
                y: popup.titleHeight - topMargin
                width: popup.popupWidth + inset
                readonly property real inset: 10
                topMargin: inset
                height: Math.min(contentHeight + topMargin, popup.maxHeight - popup.titleHeight + topMargin)
                objectName: "notificationList"
                model: rowModel
                spacing: 0
                interactive: contentHeight + topMargin > height + 0.5
                Primitives.Overscroll { id: past; target: notificationList }
                // rows recede at the title row's bottom: the first card's top.
                readonly property real headerBottom: topMargin

                Behavior on height {
                    NumberAnimation {
                        duration: popup.exitDuration
                        easing.type: Easing.OutQuint
                    }
                }

                // the receding rows' own blur, for the scroll edge to take
                // max(6p, 10b) per pixel in one pass (scrolledge.ts radiusAt).
                function blurRows(): var {
                    const out = []
                    void contentY; void count
                    for (const child of contentItem.children) {
                        const r = child.recession
                        if (!r || r.retired || !(r.blur > 0.02)) continue
                        out.push({ top: child.span.top, bottom: child.span.bottom, radius: r.blur })
                    }
                    return out.sort((a, b) => b.radius - a.radius).slice(0, EdgeLogic.maxRows)
                }

                // keep what's visible still while rows arrive and leave above
                // it (stack.ts scrollAnchor): pin the first row not on its way
                // out at its offset under contentY. at the top nothing is
                // pinned, so arrivals show at the top. a finger or a flick
                // owns contentY while it moves: no pinning then, and the
                // anchor is taken again where it stops. a leaving anchor hands
                // off to the row after it before it collapses, and nothing
                // re-picks the anchor until the collapse is over.
                readonly property real start: originY - topMargin
                readonly property real end: originY + contentHeight + bottomMargin - height
                property QtObject anchorRow: null
                property real anchorOffset: 0
                property bool pinning: false
                function rowItems(): var {
                    const out = []
                    for (let i = 0; i < count; i++) out.push(itemAtIndex(i))
                    return out
                }
                readonly property bool userMoving: moving || dragging || flicking
                function rowIndex(wrapper): int {
                    const items = rowItems()
                    return items.findIndex(it => it && it.modelData === wrapper)
                }
                function leaving(wrapper): void {
                    collapse.restart()
                    if (wrapper !== anchorRow) return
                    const items = rowItems()
                    const rows = items.map(it => it ? { y: it.y, h: it.height } : { y: -1e9, h: 0 })
                    const h = Logic.anchorHandoff(rows, contentY, rowIndex(wrapper), i => !items[i] || !items[i].modelData || items[i].modelData.removing || items[i].height <= 0)
                    anchorRow = h ? items[h.index].modelData : null
                    anchorOffset = h ? h.offset : 0
                }
                // hidden group members and a parked or unmapped stack: no exit.
                function exitShows(wrapper): bool {
                    const item = rowItems().find(it => it && it.modelData === wrapper)
                    const span = item && item.shown ? { top: item.y - contentY, bottom: item.y + item.contentH - contentY } : null
                    return Logic.exitPlays(span, height, popup.visible && !popup.parked && snapshot.revealed)
                }
                // an arrival keyed `key` goes in at the top (before: the
                // keys now; from: the row moving there, or -1): hold a row
                // that is shown before and after and never moves (stack.ts
                // stableAfterArrival), measured before anything moves.
                function arriving(key: string, before: var, from: int): void {
                    if (!anchorRow) return
                    const items = rowItems()
                    const rows = items.map(it => it ? { y: it.y, h: it.height } : { y: -1e9, h: 0 })
                    const stable = Logic.stableAfterArrival(before, popup.expanded, key, from).map((ok, i) => ok && !!items[i] && !!items[i].modelData && !items[i].modelData.removing)
                    const a = Logic.arrivalAnchor(rows, contentY, rowIndex(anchorRow), stable)
                    anchorRow = a ? items[a.index].modelData : null
                    anchorOffset = a ? a.offset : 0
                    // nothing re-picks the anchor while rows move.
                    collapse.restart()
                }
                function slotOf(wrapper): var {
                    const item = rowItems().find(it => it && it.modelData === wrapper)
                    return item ? item.slot : null
                }
                // each painted row's visible span, for the input mask: where
                // it is now, an arrival still off to the side.
                function paintedSpans(): var {
                    const out = []
                    void contentY; void count; void height
                    for (const child of contentItem.children) {
                        const r = child.recession
                        if (!r || r.retired || !child.shown || !child.modelData || child.modelData.removing) continue
                        out.push({ top: child.span.top, bottom: child.span.bottom, x: child.x })
                    }
                    return out
                }
                // a removal's collapse, plus a frame.
                Timer {
                    id: collapse
                    interval: popup.exitDuration + 50
                    // the collapse may have shrunk the extent below contentY
                    // (several rows leaving at the bottom): clamp first, then
                    // take the anchor from where the list really is.
                    onTriggered: { notificationList.repin(); notificationList.capture() }
                }
                onMovementEnded: capture()
                onFlickEnded: capture()
                function capture(): void {
                    if (pinning || (collapse.running && !userMoving)) return
                    const items = rowItems()
                    const rows = items.map(it => it ? { y: it.y, h: it.height } : { y: -1e9, h: 0 })
                    const a = Logic.scrollAnchor(rows, contentY, start, i => !items[i] || !items[i].modelData || items[i].modelData.removing || items[i].height <= 0)
                    anchorRow = a ? items[a.index].modelData : null
                    anchorOffset = a ? a.offset : 0
                }
                function repin(): void {
                    if (pinning || userMoving) return
                    // no anchor: at the top, new rows show at the top.
                    let y = start
                    if (anchorRow) {
                        const item = rowItems().find(it => it && it.modelData === anchorRow)
                        // anchor gone: keep where we are, within the new extent.
                        y = item && !anchorRow.removing ? Logic.anchoredY(item.y, anchorOffset, start, end)
                            : Math.max(start, Math.min(contentY, Math.max(start, end)))
                    }
                    if (Math.abs(y - contentY) < 0.01) return
                    pinning = true
                    contentY = y
                    pinning = false
                }
                onContentYChanged: capture()
                onContentHeightChanged: repin()
                onOriginYChanged: repin()
                onHeightChanged: repin()

                delegate: Item {
                    id: row
                    required property int uid
                    required property int index
                    // read once: the wrapper outlives its removal animation.
                    readonly property QtObject modelData: popup.wrappers[uid] ?? null
                    onYChanged: if (modelData && modelData === notificationList.anchorRow) notificationList.repin()

                    // this row's place in its group (stack.ts groupSlots).
                    readonly property var slot: (modelData && modelData.removing && modelData.lastSlot) || (popup.slots[index] ?? { key: "", pos: 0, size: 1, collapsed: false, shown: true, header: false })
                    readonly property bool shown: slot.shown
                    readonly property bool fronting: slot.collapsed && slot.pos === 0
                    readonly property real headerHeight: slot.header ? 36 : 0
                    readonly property real cardHeight: notifItem.implicitHeight
                    readonly property real peekHeight: fronting ? Logic.peekReserve(slot.size, popup.popupWidth) : 0
                    // the row's content and the gap after it; hidden group
                    // members take no room at all.
                    readonly property real contentH: shown ? headerHeight + cardHeight + peekHeight : 0
                    readonly property real gap: shown && index < popup.lastShown ? popup.cardGap : 0
                    readonly property real inset: notificationList.inset

                    width: notificationList.width
                    height: contentH + gap
                    visible: shown && !(modelData && modelData.cut)
                    x: 0
                    // expand / collapse in place.
                    Behavior on height {
                        enabled: !removeAnim.running
                        NumberAnimation { duration: popup.exitDuration; easing.type: Easing.OutQuint }
                    }

                    // only an exit that shows holds its slot (stack.ts
                    // exitPlays); a hidden or parked row goes at once.
                    ListView.onRemove: if (modelData && modelData.exitAnimated) removeAnim.start()

                    SequentialAnimation {
                        id: removeAnim

                        PropertyAction { target: row; property: "ListView.delayRemove"; value: true }
                        ParallelAnimation {
                            NumberAnimation { target: row; property: "opacity"; to: 0; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                            NumberAnimation { target: row; property: "x"; to: popup.slideFrom; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                            NumberAnimation { target: row; property: "height"; to: 0; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        }
                        ScriptAction { script: if (row.modelData) row.modelData.release() }
                        PropertyAction { target: row; property: "ListView.delayRemove"; value: false }
                    }

                    // receding (primitives/stack.ts): once this row's
                    // untransformed top passes the title row's bottom it
                    // lifts, shrinks about its top centre, dims and blurs while
                    // the next row, drawn in front, covers it. one transform
                    // for the row's ink and the same rects for its glass.
                    readonly property real viewY: y - notificationList.contentY + past.offset
                    readonly property var recession: Logic.recede(viewY, contentH, gap, notificationList.headerBottom)
                    readonly property var span: Logic.visibleSpan(recession, viewY, contentH, gap)
                    z: index

                    // glass: the peeks first (behind), then the card. real
                    // rects, not a scaled snapshot (stack.ts recedeRect).
                    Repeater {
                        model: row.fronting ? Logic.peekFaces(row.slot.size, popup.popupWidth, row.cardHeight) : []
                        Primitives.LiquidGlass {
                            required property var modelData
                            readonly property var r: Logic.recedeRect({ x: row.inset + modelData.x, y: row.headerHeight + modelData.y, width: modelData.width, height: modelData.height }, row.recession, row.viewY, row.width)
                            x: r.x - popup.spill
                            y: r.y - popup.spill
                            width: r.width + popup.spill * 2
                            height: r.height + popup.spill * 2
                            visible: !row.recession.retired
                            opacity: modelData.opacity * row.recession.opacity
                            spec: popup.spec
                            backdrop: snapshot.texture
                            tint: "clear"
                            metrics: Logic.resolveFrame({ radius: popup.cardRadius * modelData.scale * row.recession.scale, padding: 0, border: 0, margin: 0, mask: Logic.allCorners, fit: "nested", outer: null, width: r.width, height: r.height })
                        }
                    }
                    Primitives.LiquidGlass {
                        readonly property var r: Logic.recedeRect({ x: row.inset, y: row.headerHeight, width: popup.popupWidth, height: row.cardHeight }, row.recession, row.viewY, row.width)
                        x: r.x - popup.spill
                        y: r.y - popup.spill
                        width: r.width + popup.spill * 2
                        // covered glass is cut with the ink.
                        height: Math.max(0, Math.min(r.height, row.span.bottom - row.viewY - r.y)) + popup.spill * 2
                        visible: row.shown && !row.recession.retired && height > popup.spill * 2 + 1
                        opacity: row.recession.opacity
                        spec: popup.spec
                        backdrop: snapshot.texture
                        tint: "clear"
                        metrics: Logic.resolveFrame({ radius: popup.cardRadius * row.recession.scale, padding: 0, border: 0, margin: 0, mask: Logic.allCorners, fit: "nested", outer: null, width: r.width, height: r.height })
                    }

                    Item {
                        id: face
                        width: parent.width
                        // covered ink is cut, so nothing shows through the row in front.
                        height: row.recession.resting ? row.height
                            : (row.span.bottom - row.span.top) / row.recession.scale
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
                        // its blur is the scroll edge's (blurRows): one
                        // pass, max(6p, 10b) per pixel, never stacked.

                        // an expanded group's header: app · show less · ×.
                        Item {
                            x: row.inset
                            width: popup.popupWidth
                            height: row.headerHeight
                            visible: row.slot.header
                            enabled: row.recession.resting
                            Primitives.T {
                                anchors.left: parent.left
                                anchors.leftMargin: 4
                                anchors.verticalCenter: parent.verticalCenter
                                // the key is the desktop entry; the label is the app's name.
                                text: (row.modelData && row.modelData.notification && row.modelData.notification.appName) || row.slot.key.replace(/^[a-z]+:/, "")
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
                                        onClicked: popup.setExpanded(row.slot.key, false)
                                    }
                                }
                                CircleButton { onClicked: popup.dismissGroup(row.slot.key) }
                            }
                        }

                        NotificationItem {
                            id: notifItem
                            x: row.inset
                            y: row.headerHeight
                            width: popup.popupWidth
                            height: row.cardHeight
                            // the wrapper is gone for the last frame of its exit.
                            notification: row.modelData ? row.modelData.notification : ({ summary: "", body: "", appName: "" })
                            time: row.modelData ? row.modelData.time : ""
                            groupSize: row.fronting ? row.slot.size : 1
                            // hidden members load no icon; a released wrapper
                            // lets go of its image before its notice can die.
                            iconActive: row.shown && !!row.modelData && !row.modelData.released
                            // only resting rows take taps; a receding row
                            // never activates under the one covering it.
                            enabled: row.shown && row.recession.resting
                            onDismissed: if (row.modelData) {
                                const had = popup.notifications.length
                                row.modelData.leave("dismissed")
                                popup.dismissed("one", 1, had)
                            }
                            // a collapsed group's front opens the group.
                            onActivated: if (row.fronting) popup.setExpanded(row.slot.key, true)
                        }
                    }
                }

                // an arrival slides in from its edge. a burst interrupts this
                // with `displaced` (ViewTransition, "handling interrupted
                // animations"), so displaced also finishes opacity and x:
                // otherwise a row stays at whatever opacity it had reached.
                add: Transition {
                    ParallelAnimation {
                        NumberAnimation { property: "opacity"; from: 0; to: 1; duration: popup.enterDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "x"; from: popup.slideFrom; to: 0; duration: popup.enterDuration; easing.type: Easing.OutQuint }
                    }
                }

                displaced: Transition {
                    ParallelAnimation {
                        NumberAnimation { property: "y"; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "opacity"; to: 1; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "x"; to: 0; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                    }
                }
                move: Transition {
                    ParallelAnimation {
                        NumberAnimation { property: "y"; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "opacity"; to: 1; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "x"; to: 0; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                    }
                }
                moveDisplaced: Transition {
                    ParallelAnimation {
                        NumberAnimation { property: "y"; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "opacity"; to: 1; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                        NumberAnimation { property: "x"; to: 0; duration: popup.exitDuration; easing.type: Easing.OutQuint }
                    }
                }
            }

            // rows blur and fade past the bare edges while more is hidden
            // there (primitives/ScrollEdge.qml); a list that fits skips it.
            Primitives.ScrollEdge {
                id: edge
                z: 1
                target: notificationList
                bandTop: 32
                bandBottom: 32
                rows: notificationList.blurRows()
            }
        }
    }

    // a round × on the surface: clear all, dismiss a group.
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
