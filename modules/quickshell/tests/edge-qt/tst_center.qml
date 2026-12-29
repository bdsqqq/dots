// what the notification center's list costs and how its groups move, with the
// real cards: NotificationCenter.qml over NotificationHistory.qml. counts, not
// times. `counts` is ./run.ts's. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell

TestCase {
    id: test
    name: "center"
    when: windowShown
    width: 100
    height: 100
    visible: true

    Component { id: centerType; NotificationCenter {} }
    Component { id: historyType; NotificationHistory {} }

    property var history: null
    property var centers: []
    property int closes: 0
    function notice(id, app) {
        return { id: id, summary: "summary " + id, body: "a body that wraps over to a second line of text for number " + id + (id % 3 ? "" : " and then to a third line, taller than the others"),
            appName: app, desktopEntry: app, appIcon: "", image: "", actions: id % 4 ? [] : [{ text: "go" }], dismiss: () => closes++ }
    }
    function init() {
        Quickshell.captures = true
        closes = 0
        history = historyType.createObject(test)
    }
    function cleanup() {
        for (const c of centers) c.destroy()
        centers = []
        history.destroy()
        Quickshell.captures = false
        wait(0)
    }
    function fill(entries, apps) { for (let i = 1; i <= entries; i++) history.record(notice(i, "app" + i % apps)) }
    function make() {
        const c = centerType.createObject(null, { screen: Quickshell.screen, history: history, keyed: true })
        centers = centers.concat([c])
        wait(50)
        return c
    }
    function list(c) { return findChild(c.contentItem, "centerList") }
    function row(c, id) {
        for (let i = 0; i < list(c).count; i++) if (list(c).itemAtIndex(i)?.eid === id) return list(c).itemAtIndex(i)
        return null
    }
    function spent(c, act) {
        const was = Object.assign({}, c.counts)
        act()
        return ["syncs", "layouts", "made"].map(k => `${k} ${c.counts[k] - was[k]}`).join()
    }
    // every card in view, in viewport px.
    function look(c) {
        const v = list(c), out = []
        v.forceLayout()
        v.forceLayout()
        for (let i = 0; i < v.count; i++) {
            const r = v.itemAtIndex(i)
            if (!r || r.height <= 0) continue
            const y = r.y - v.contentY
            if (y + r.height > 0 && y < v.height) out.push(`${r.eid}:${y.toFixed(1)}+${r.height.toFixed(1)}${r.shown ? "" : " hidden"}`)
        }
        return out.join("  ")
    }

    function test_closedArrivalMakesOneCard() {
        fill(100, 10)
        const c = make()
        compare(list(c).count, 10)
        for (let i = 0; i < 5; i++) compare(spent(c, () => history.record(notice(200 + i, "app" + i))), "syncs 1,layouts 1,made 1")
        const made = c.counts.made
        wait(300)
        compare(c.counts.made, made, "nor any later")
        compare(list(c).count, 10)
        c.isOpen = true
        tryVerify(() => list(c).count === 100, 10000, "a row for each once it is up")
        c.isOpen = false
        tryVerify(() => list(c).count === 10, 2000)
    }
    // nothing is left to build, or to grow, as it opens.
    function test_closedListIsReady() {
        fill(9, 3)
        const c = make()
        for (const id of [9, 8, 7]) verify(row(c, id), "card " + id)
        const at = look(c), made = c.counts.made
        c.isOpen = true
        compare(look(c), at)
        compare(c.counts.made, made)
    }
    function test_clearIsOnePass() {
        fill(100, 10)
        const c = make()
        c.isOpen = true
        compare(spent(c, () => history.clearAll()), "syncs 1,layouts 1,made 0")
        compare(closes, 100)
        compare(list(c).count, 0)
    }
    function test_rowsKeepTheirItems() {
        fill(12, 3)
        const c = make()
        c.isOpen = true
        tryVerify(() => list(c).count === 12, 5000)
        const was = Object.create(null)
        for (const e of history.entries) was[e.id] = row(c, e.id)
        const same = () => history.entries.every(e => !was[e.id] || row(c, e.id) === was[e.id])
        c.setExpanded("desktop:app1", true)
        verify(same())
        compare(spent(c, () => history.record(notice(200, "app0"))), "syncs 1,layouts 1,made 1")
        verify(same())
        compare(spent(c, () => history.dismiss(10)), "syncs 1,layouts 1,made 0")
        c.setExpanded("desktop:app1", false)
        verify(same())
    }
    function test_order() {
        fill(12, 3)
        const c = make()
        const shown = () => { const out = []; for (let i = 0; i < list(c).count; i++) if (list(c).itemAtIndex(i).shown) out.push(list(c).itemAtIndex(i).eid); return out.join() }
        c.isOpen = true
        compare(shown(), "12,11,10")
        c.setExpanded("desktop:app1", true)
        compare(shown(), "12,11,10,7,4,1")
        compare(c.slots.map(s => s.key.slice(-1)).join(""), "000022221111")
    }
    function test_scrollHolds() {
        fill(40, 20)
        const c = make()
        c.isOpen = true
        wait(20)
        c.scrollTo(700)
        const at = look(c)
        tryVerify(() => { compare(look(c), at); return list(c).count === 40 }, 5000)
        history.record(notice(200, "new"))
        for (let i = 0; i < 20; i++) { compare(look(c), at); wait(16) }
    }

    // else its row would set out for another height than it ends at.
    function test_openedCardsAreLaidOut() {
        fill(9, 3)
        const c = make()
        c.isOpen = true
        c.setExpanded("desktop:app1", true)
        const at = [4, 1].map(id => row(c, id).cardHeight)
        wait(400)
        compare([4, 1].map(id => row(c, id).cardHeight), at)
    }

    // a group whose rows were made as it opened moves as one that had them.
    function test_movesAlike_data() {
        const key = "desktop:app1", app1 = i => history.entries.filter(e => e.key === key)[i].id
        const open = on => () => { for (const c of centers) c.setExpanded(key, on) }
        return [
            { tag: "open", steps: [open(true)] },
            { tag: "open and close", steps: [open(true), open(false)] },
            { tag: "turned around twice", steps: [open(true), open(false), open(true)], every: 40 },
            { tag: "dismissed as it opens", steps: [open(true), () => history.dismiss(app1(1))], every: 40 },
            { tag: "front dismissed as it opens", steps: [open(true), () => history.dismiss(app1(0))], every: 40 },
            { tag: "arrival as it closes", steps: [open(true), open(false), () => history.record(notice(200, "app1"))], every: 40 },
            { tag: "front dismissed, closed", steps: [() => history.dismiss(app1(0))] },
            { tag: "arrival", steps: [() => history.record(notice(200, "app1"))] }
        ]
    }
    function test_movesAlike(d) {
        fill(9, 3)
        const ready = make(), fresh = make()
        ready.isOpen = true
        tryVerify(() => list(ready).count === 9, 5000)
        fresh.isOpen = true
        compare(list(fresh).count, 3)
        const seen = Object.create(null)
        for (const [i, step] of d.steps.entries()) {
            step()
            // the last one plays out.
            for (const end = Date.now() + (i < d.steps.length - 1 && d.every || 300); Date.now() < end; wait(4)) {
                const a = look(ready)
                compare(look(fresh), a)
                seen[a] = true
            }
        }
        // one that popped would look its last from the first.
        verify(Object.keys(seen).length > 1, "it moves")
    }
}
