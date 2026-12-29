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
    // hidden members cost nothing: no card as it opens or stays open, none to
    // take down as it closes.
    function test_collapsedGroupStaysOneCard() {
        fill(100, 1)
        const c = make()
        const made = c.counts.made
        for (const open of [true, false, true]) {
            c.isOpen = open
            wait(400)
            compare(list(c).count, 1, open ? "open" : "closed")
        }
        compare(c.counts.made, made)
    }
    // only what fits is built, however long the group.
    function test_openGroupBuildsWhatFits() {
        fill(100, 1)
        const c = make()
        c.isOpen = true
        wait(20)
        const made = c.counts.made
        c.setExpanded("desktop:app0", true)
        wait(400)
        compare(list(c).count, 100)
        verify(c.counts.made - made <= 30, `${c.counts.made - made} cards`)
        c.setExpanded("desktop:app0", false)
        tryVerify(() => list(c).count === 1, 2000)
    }
    // closed on an open group, then opened again before its rows are back.
    function test_reopenedAtOnce() {
        fill(100, 10)
        const c = make()
        c.isOpen = true
        wait(20)
        const at = look(c)
        c.setExpanded("desktop:app0", true)
        wait(300)
        c.isOpen = false
        tryVerify(() => !c.mapped, 2000)
        c.isOpen = true
        compare(list(c).count, 10)
        // the front's own height is still on its way back.
        tryVerify(() => look(c) === at, 1000)
    }
    function test_rowsKeepTheirItems() {
        fill(12, 3)
        const c = make()
        c.isOpen = true
        c.setExpanded("desktop:app1", true)
        wait(300)
        const was = Object.create(null)
        for (const e of history.entries) was[e.id] = row(c, e.id)
        const same = () => history.entries.every(e => !was[e.id] || row(c, e.id) === was[e.id])
        compare(spent(c, () => history.record(notice(200, "app0"))), "syncs 1,layouts 1,made 1")
        verify(same())
        compare(spent(c, () => history.dismiss(4)), "syncs 1,layouts 1,made 0")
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
        history.record(notice(200, "new"))
        for (let i = 0; i < 20; i++) { compare(look(c), at); wait(16) }
    }

    // a big group's hidden members don't move the end of the list.
    function test_endHolds() {
        for (let i = 1; i <= 100; i++) history.record(notice(i, i % 5 === 1 && i < 96 ? "one" + i : "big"))
        const c = make()
        c.isOpen = true
        for (let i = 0; i < 10; i++) { list(c).forceLayout(); list(c).contentY = list(c).end; wait(5) }
        verify(row(c, 1), "the last card")
        const at = look(c)
        for (let i = 0; i < 40; i++) { compare(look(c), at); wait(16) }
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

    // late rows grow in step with the first ones, from nothing to their height.
    function test_membersGrowTogether() {
        fill(100, 1)
        const c = make()
        c.isOpen = true
        wait(20)
        c.setExpanded("desktop:app0", true)
        const seen = Object.create(null)
        for (const end = Date.now() + 400; Date.now() < end; wait(4)) {
            const parts = []
            for (let i = 1; i < list(c).count; i++) {
                const r = list(c).itemAtIndex(i)
                if (r) parts.push(r.height / (r.contentH + r.gap))
            }
            verify(Math.max(...parts) - Math.min(...parts) < 0.01, parts.map(p => p.toFixed(3)).join())
            seen[parts[0].toFixed(3)] = true
        }
        verify("1.000" in seen)
        verify(Object.keys(seen).length > 1, "it moves")
    }
}
