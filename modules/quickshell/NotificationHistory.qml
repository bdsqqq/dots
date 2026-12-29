// NotificationHistory.qml
// what the notification center lists (NotificationCenter.qml): every notice
// the popups received, kept after its popup expires, until the user dismisses
// it here or on its popup, or its sender closes it. entries are snapshots, so
// they outlive the server's object; `live` points at that object only while a
// popup still retains it (its actions work then, never after).
//
// one per shell; shell.qml records arrivals, every screen's popups their
// updates. nothing here runs on a timer.
//
// @prop entries - read-only array, newest first: { id, key, summary, body,
//   appName, desktopEntry, appIcon, image, time, live }
// @prop kept - { muted }, the muted ids as JSON text; shell.qml passes one
//   that survives a reload
// @fn record(notification) - an arrival or a replacement (same id: updated
//   in place, moved to the top); returns the entry's id
// @fn idOf(notification) - the entry it is live in, or 0
// @fn setMuted(id, on), isMuted(id) - live notices do not disturb took off the
//   popups: a new output or a shell reload lists them again without popping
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

    property QtObject kept: QtObject { property string muted: "[]" }
    function isMuted(id: int): bool {
        return JSON.parse(kept.muted).indexOf(id) >= 0
    }
    function setMuted(id: int, on: bool): void {
        if (isMuted(id) === on) return
        const ids = JSON.parse(kept.muted)
        kept.muted = JSON.stringify(on ? ids.concat([id]) : ids.filter(x => x !== id))
    }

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

    function idOf(n): int {
        const e = entries.find(e => e.live === n)
        return e ? e.id : 0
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
    // (its popup hears `closed` and forgets it again: a no-op). all of them
    // leave `entries` in one change, since each one lays the center out again,
    // and before any `dismiss`, whose handlers may record a new one.
    function dismissAll(gone, action = "one"): void {
        if (gone.length === 0) return
        const had = count
        entries = entries.filter(e => !gone.includes(e))
        for (const { live } of gone) if (live && typeof live.dismiss === "function") live.dismiss()
        Logic.recordEvent("notification.dismiss", "interactive", "succeeded", 0, { surface: "center", action: action, changedCount: gone.length, itemCount: had })
    }
    function dismiss(id: int): void { dismissAll(entries.filter(e => e.id === id)) }
    function dismissGroup(key: string): void { dismissAll(entries.filter(e => e.key === key), "group") }
    function clearAll(): void { dismissAll(entries, "all") }
}
