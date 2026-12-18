// NotificationHistory.qml
// what the notification center lists (NotificationCenter.qml): every notice
// the popups received, kept after its popup expires, until the user dismisses
// it here or on its popup, or its sender closes it. entries are snapshots, so
// they outlive the server's object; `live` points at that object only while a
// popup still retains it (its actions work then, never after).
//
// one per shell; every screen's popups record into it (shell.qml). nothing
// here runs on a timer.
//
// @prop entries - read-only array, newest first: { id, key, summary, body,
//   appName, desktopEntry, appIcon, image, time, live }
// @fn record(notification) - an arrival or a replacement (same id: updated
//   in place, moved to the top); returns the entry's id
// @fn forget(id) - gone for good: the user dismissed it, or its sender closed it
// @fn detach(id) - its popup released the server object: keep the snapshot
// @fn dismiss(id), dismissGroup(key), clearAll() - the center's ×s: also
//   dismiss a notice that is still live, which closes its popup

import QtQuick
import "primitives/FrameLogic.js" as Logic

QtObject {
    id: root

    property var entries: []
    readonly property int count: entries.length
    property int nextLocal: 0

    function snapshot(n, previous): var {
        // stand-ins (a test harness) may lack an id: give them a local one.
        const id = n.id > 0 ? n.id : (previous ? previous.id : -(++nextLocal))
        return {
            id: id,
            key: Logic.groupKey(n.desktopEntry, n.appName, id),
            summary: n.summary || "",
            body: n.body || "",
            appName: n.appName || "",
            desktopEntry: n.desktopEntry || "",
            appIcon: n.appIcon || "",
            image: n.image || "",
            time: Qt.formatTime(new Date(), "hh:mm"),
            live: n
        }
    }

    // returns the entry's id, for its popup to forget or detach it later.
    function record(n): int {
        if (!n) return 0
        const at = Logic.historyMatch(entries, n, n.id > 0 ? n.id : 0)
        const e = snapshot(n, at >= 0 ? entries[at] : null)
        const rest = at >= 0 ? entries.filter((_, i) => i !== at) : entries
        entries = [e].concat(rest).slice(0, Logic.historyLimit)
        return e.id
    }

    function indexOf(id: int): int {
        for (let i = 0; i < entries.length; i++) if (entries[i].id === id) return i
        return -1
    }

    function forget(id: int): void {
        const i = indexOf(id)
        if (i >= 0) entries = entries.filter((_, j) => j !== i)
    }

    function detach(id: int): void {
        const i = indexOf(id)
        if (i < 0 || !entries[i].live) return
        // a server image borrowed from the live notice goes with it.
        const img = entries[i].image
        const e = Object.assign({}, entries[i], { live: null, image: img.startsWith("image://qsimage/") ? "" : img })
        const next = entries.slice()
        next[i] = e
        entries = next
    }

    // the user's dismissal: a live notice is dismissed with the server too
    // (its popup hears `closed` and forgets it again: a no-op).
    function dismissEntry(e): void {
        const live = e.live
        forget(e.id)
        if (live && typeof live.dismiss === "function") live.dismiss()
    }
    function dismiss(id: int): void {
        const i = indexOf(id)
        if (i >= 0) dismissEntry(entries[i])
    }
    function dismissGroup(key: string): void {
        for (const e of entries.filter(x => x.key === key)) dismissEntry(e)
    }
    function clearAll(): void {
        for (const e of entries.slice()) dismissEntry(e)
    }
}
