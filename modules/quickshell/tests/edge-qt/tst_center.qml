// what the notification center's list costs and how its groups move, with the
// real cards: NotificationCenter.qml over NotificationHistory.qml. counts, not
// times. `counts` is ./run.ts's. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import "design" as Design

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
    property var fired: []
    function notice(id, app) {
        return { id: id, summary: "summary " + id, body: "a body that wraps over to a second line of text for number " + id + (id % 3 ? "" : " and then to a third line, taller than the others"),
            appName: app, desktopEntry: app, appIcon: "", image: "", actions: id % 4 ? [] : [{ text: "go", invoke: () => fired.push(id) }], dismiss: () => closes++ }
    }
    function init() {
        Quickshell.captures = true
        closes = 0
        fired = []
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
    // closed on an open group: what fits is not brought back row by row, and
    // nothing runs once it is closed, or open and still.
    function test_closingCostsFewLayouts() {
        for (let i = 1; i <= 100; i++) history.record(notice(i, i <= 90 ? "one" + i : "big"))
        const c = make()
        c.isOpen = true
        wait(20)
        c.setExpanded("desktop:big", true)
        wait(400)
        const was = c.counts.layouts
        c.isOpen = false
        tryVerify(() => !c.mapped, 2000)
        wait(300)
        verify(c.counts.layouts - was <= 12, `${c.counts.layouts - was} closing`)
        const reopened = c.counts.layouts
        c.isOpen = true
        tryVerify(() => list(c).count === 91, 2000)
        wait(300)
        verify(c.counts.layouts - reopened <= 12, `${c.counts.layouts - reopened} opening`)
        for (const open of [true, false]) {
            c.isOpen = open
            wait(400)
            const rest = JSON.stringify(c.counts)
            wait(300)
            compare(JSON.stringify(c.counts), rest, "at rest")
            verify(!c.busy, "a timer runs at rest")
        }
    }
    function find(item, test) {
        for (const child of item.children) {
            const hit = test(child) ? child : find(child, test)
            if (hit) return hit
        }
        return null
    }
    // the card's own button does what its notice says.
    function fire(c, id) {
        const card = find(row(c, id), i => "pinned" in i)
        tryVerify(() => card.enabled, 2000, "card " + id)
        card.pinned = true
        const chip = () => find(card, i => i.modelData?.text === "go" && i.width > 0)
        tryVerify(() => chip(), 1000, "its action")
        wait(200)
        mouseClick(chip())
        compare(fired.splice(0), [id])
    }
    function test_actionsFireAfterRefill() {
        fill(100, 1)
        const c = make()
        c.isOpen = true
        wait(20)
        fire(c, 100)
        c.setExpanded("desktop:app0", true)
        wait(400)
        fire(c, 96)
        // out of the list's reach and back: made again.
        const old = row(c, 96)
        c.scrollTo(6000)
        wait(50)
        verify(row(c, 96) !== old)
        c.scrollTo(0)
        wait(50)
        fire(c, 96)
        c.setExpanded("desktop:app0", false)
        tryVerify(() => list(c).count === 1, 2000)
        fire(c, 100)
        c.isOpen = false
        tryVerify(() => !c.mapped, 2000)
        c.isOpen = true
        wait(300)
        fire(c, 100)
    }
    // whatever comes while a group opens, each act lands, and no card on show
    // is left without its text.
    function test_interruptedOpening_data() {
        const key = "desktop:app1", ids = () => history.entries.filter(e => e.key === key).map(e => e.id)
        const acts = {
            "second tap": c => { c.setExpanded(key, false); return () => !c.expanded[key] && ids().length === 10 },
            "show less": c => { mouseClick(find(c.contentItem, i => i.text === "show less").parent); return () => !c.expanded[key] && ids().length === 10 },
            "off and on": c => { c.setExpanded(key, false); c.setExpanded(key, true); return () => !!c.expanded[key] && ids().length === 10 },
            "another group": c => { c.setExpanded("desktop:app2", true); return () => !!c.expanded[key] && !!c.expanded["desktop:app2"] },
            "front dismissed": () => { const id = ids()[0]; history.dismiss(id); return () => !ids().includes(id) && ids().length === 9 },
            "member dismissed": () => { const id = ids()[2]; history.dismiss(id); return () => !ids().includes(id) && ids().length === 9 },
            "arrival in it": () => { history.record(notice(200, "app1")); return () => ids()[0] === 200 && ids().length === 11 },
            "arrival elsewhere": () => { history.record(notice(200, "app3")); return () => ids().length === 10 && history.count === 31 },
            "clear all": () => { history.clearAll(); return () => history.count === 0 },
            "closed": c => { c.isOpen = false; return () => !c.mapped && history.count === 30 }
        }
        const out = []
        for (const name in acts) for (const at of [0, 20, 60]) out.push({ tag: `${name} at ${at}`, act: acts[name], at: at, key: key })
        return out
    }
    function test_interruptedOpening(d) {
        fill(30, 3)
        const c = make()
        c.isOpen = true
        wait(20)
        c.setExpanded(d.key, true)
        if (d.at > 0) wait(d.at)
        const landed = d.act(c)
        // at once, but for the slide out.
        if (c.isOpen) verify(landed())
        else tryVerify(landed, 1000)
        compare(c.synced.map(e => e.id).sort().join(), history.entries.map(e => e.id).sort().join())
        tryVerify(() => !c.busy, 1000)
        wait(300)
        const want = c.slots.map((s, i) => s.shown ? c.synced[i].id : 0).filter(id => id > 0)
        compare(history.entries.length, c.slots.length)
        const got = []
        for (let i = 0; i < list(c).count; i++) {
            const r = list(c).itemAtIndex(i)
            if (r) verify(r.card && r.glazed, "row " + r.eid)
            if (r) verify(Math.abs(r.height - r.contentH - r.gap) < 0.1, "height " + r.eid)
            got.push(r ? r.eid : want[i])
        }
        compare(got.join(), want.join())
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
        tryVerify(() => list(c).count === 6, 1000)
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
        for (let i = 0; i < 10; i++) { list(c).forceLayout(); c.scrollTo(list(c).end - list(c).start); wait(5) }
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
        tryVerify(() => list(c).count === 5, 1000)
        const at = [4, 1].map(id => row(c, id).cardHeight)
        wait(400)
        compare([4, 1].map(id => row(c, id).cardHeight), at)
    }

    // one that comes into view while a group opens was not part of it.
    function test_enteringMidExpandIsFullHeight() {
        fill(100, 1)
        const c = make()
        c.isOpen = true
        wait(20)
        c.setExpanded("desktop:app0", true)
        const share = r => r.height / (r.contentH + r.gap)
        const built = () => { const out = []; for (let i = 1; i < list(c).count; i++) if (list(c).itemAtIndex(i)) out.push(list(c).itemAtIndex(i)); return out }
        tryVerify(() => built().length > 5 && share(built()[0]) > 0.3, 2000)
        const was = built().map(r => r.eid)
        // Qt can prebuild more than six rows below the viewport. Leave one
        // opening member so a new row must enter alongside it.
        for (let i = 1; i < was.length; i++) history.dismiss(c.rows[1].id)
        list(c).forceLayout()
        const came = built().filter(r => !was.includes(r.eid))
        verify(came.length > 0, "some came")
        for (const r of came) compare(share(r).toFixed(2), "1.00", "row " + r.eid)
    }

    // a member that becomes the front as its group opens goes on from its height.
    function test_newFrontMidExpandDoesNotJump() {
        fill(12, 3)
        const c = make()
        c.isOpen = true
        wait(20)
        c.setExpanded("desktop:app0", true)
        for (let i = 0; i < 500 && !(row(c, 9)?.height > 0); i++) wait(1)
        const was = row(c, 9).height
        verify(was > 0 && was < 0.8 * (row(c, 9).contentH + row(c, 9).gap), "still opening: " + was)
        history.dismiss(12)
        verify(row(c, 9).slot.header)
        verify(row(c, 9).height - was < 20, `${was} -> ${row(c, 9).height}`)
        tryVerify(() => Math.abs(row(c, 9).height - row(c, 9).contentH - row(c, 9).gap) < 0.1, 1000)
    }

    // enter() lays out the opening rows before clearing births. Qt may then
    // populate more of the list offscreen, even before the next test sample.
    function test_membersGrowTogether() {
        fill(100, 1)
        const c = make()
        c.isOpen = true
        wait(20)
        const opening = new Set()
        const v = list(c)
        c.birthsChanged.connect(() => {
            if (Object.keys(c.births).length || opening.size) return
            for (let i = 1; i < v.count; i++) {
                const r = v.itemAtIndex(i)
                if (r) opening.add(r.eid)
            }
        })
        c.setExpanded("desktop:app0", true)
        tryVerify(() => opening.size > 1, 1000)
        const seen = Object.create(null)
        for (const end = Date.now() + 400; Date.now() < end; wait(4)) {
            const parts = []
            for (let i = 1; i < v.count; i++) {
                const r = v.itemAtIndex(i)
                if (!r) continue
                const full = r.contentH + r.gap
                if (opening.has(r.eid)) parts.push(r.height / full)
                else compare(r.height, full, "late row " + r.eid)
            }
            verify(Math.max(...parts) - Math.min(...parts) < 0.01, parts.map(p => p.toFixed(3)).join())
            seen[parts[0].toFixed(3)] = true
        }
        verify("1.000" in seen)
        verify(Object.keys(seen).length > 1, "it moves")
    }
    function test_the_list_stretches_past_its_start() {
        fill(20, 20)
        const c = make()
        c.isOpen = true
        tryVerify(() => c.slide.still && c.usable)
        wait(50)
        const l = list(c)
        verify(l.interactive)
        const past = () => l.contentItem.mapToItem(l, 0, 0).y + l.contentY
        const at = l.contentY, extent = l.contentHeight
        const t = touchEvent(c.contentItem)
        t.press(0, l, 100, 100).commit()
        for (let i = 1; i <= 10; i++) { wait(16); t.move(0, l, 100, 100 + i * 10).commit() }
        wait(40)
        verify(past() > 40 && past() < 50, "stretched: " + past())
        // another finger changes nothing by landing or lifting.
        const was = past()
        t.stationary(0).press(1, l, 200, 100).commit()
        wait(40)
        compare(past(), was)
        t.stationary(0).release(1, l, 200, 100).commit()
        wait(40)
        compare(past(), was)
        t.release(0, l, 100, 100 + 100).commit()
        tryVerify(() => past() === 0 && !l.moving)
        compare(Design.Motion.active, 0)
        compare(l.contentY, at)
        compare(l.contentHeight, extent)
        compare(closes, 0)
        verify(c.isOpen)
    }

    // how far the card being read strays from its place, over every frame drawn.
    function strayed(c, id, act) {
        const r = row(c, id), at = r.viewY
        let most = 0
        const watch = () => most = Math.max(most, Math.abs((row(c, id)?.viewY ?? 1e4) - at))
        c.frameSwapped.connect(watch)
        act()
        c.frameSwapped.disconnect(watch)
        return most
    }
    function read(c, y) {
        c.isOpen = true
        tryVerify(() => c.usable && !c.busy)
        c.scrollTo(y)
        wait(350)
    }
    function test_hidden_ones_leave_above() {
        fill(60, 20)
        const c = make()
        read(c, 675)
        const most = strayed(c, 55, () => { for (const id of [17, 37]) { history.forget(id); wait(350) } })
        verify(most < 1, most)
    }
    function test_groups_turn_above_data() { return [{ tag: "open", on: true }, { tag: "shut", on: false }] }
    function test_groups_turn_above(d) {
        fill(60, 20)
        const c = make(), keys = [0, 1, 2].map(i => history.entries[i].key)
        if (!d.on) for (const k of keys) c.setExpanded(k, true)
        read(c, d.on ? 675 : 1500)
        const id = list(c).anchorId
        const most = strayed(c, id, () => { for (const k of keys) { c.setExpanded(k, d.on); wait(120) } wait(400) })
        verify(most < 1, most)
    }

    // what comes, goes, is replaced, opens and shuts above, in and below what is read.
    // the card being read keeps its place on every frame, unless the list ends there
    // or it is its own group that changes.
    property int from: 1
    property int seeds: 8
    function test_the_card_being_read_stays_data() { return Array.from({ length: seeds }, (_, i) => ({ tag: "seed " + (from + i), seed: from + i })) }
    function test_the_card_being_read_stays(d) {
        fill(60, 20)
        const c = make(), l = list(c)
        c.isOpen = true
        tryVerify(() => c.usable && !c.busy)
        let roll = d.seed * 7919, last = 100, most = 0, worst = ""
        const below = n => { roll = roll * 48271 % 2147483647; return Math.floor(roll / 2147483647 * n) }
        below(2)
        let id = 0, at = 0, what = "", ends = false
        const look = () => {
            const r = id ? row(c, id) : null
            if (!r || !r.shown || l.contentY <= l.start + 1 || l.contentY >= l.end - 1) ends = true
            if (ends) return
            const off = Math.abs(r.viewY - at)
            if (off > most) { most = off; worst = what }
        }
        c.frameSwapped.connect(look)
        for (let k = 0; k < 40; k++) {
            if (k % 4 === 0) {
                id = 0
                c.scrollTo((0.15 + below(70) / 100) * (l.end - l.start))
                wait(350)
                id = l.anchorId
                at = row(c, id)?.viewY ?? 0
                ends = false
            }
            const all = history.entries, e = all[below(all.length)], mine = all.find(x => x.id === id)?.key
            // its own group may move: another card is read from here on.
            const act = below(5)
            const app = act === 0 || act === 2 ? below(24) : 0
            const key = act === 0 || act === 2 ? "desktop:app" + app : e.key
            if (key === mine || (act === 2 && e.key === mine)) continue
            what = JSON.stringify([k, act, e.id, key, id])
            switch (act) {
            case 0: history.record(notice(++last, "app" + app)); break
            case 1: history.forget(e.id); break
            case 2: history.record(notice(e.id, "app" + app)); break
            default: c.setExpanded(e.key, !c.expanded[e.key]); break
            }
            wait([0, 16, 60, 350][below(4)])
        }
        wait(400)
        c.frameSwapped.disconnect(look)
        verify(most < 1, most + " " + worst)
    }

    // what moved the card isn't followed yet, and someone scrolls.
    function test_a_scroll_before_it_is_followed_data() { return ["scrollTo", "finger", "wheel"].map(how => ({ tag: how })) }
    function test_a_scroll_before_it_is_followed(d) {
        fill(60, 20)
        const c = make(), l = list(c)
        read(c, 675)
        const t = touchEvent(c.contentItem), was = l.contentY
        if (d.tag === "finger") t.press(0, l, 100, 300).commit()
        row(c, l.anchorId).y += 30
        verify(l.astray)
        if (d.tag === "scrollTo") c.scrollTo(was - l.start + 300)
        else if (d.tag === "wheel") mouseWheel(l, 100, 300, 0, -240)
        else for (let i = 1; i <= 6; i++) t.move(0, l, 100, 300 - i * 20).commit()
        if (d.tag === "finger") { wait(80); t.move(0, l, 100, 180).commit(); wait(80); t.release(0, l, 100, 180).commit() }
        wait(500)
        const went = l.contentY - was
        verify(d.tag === "scrollTo" ? Math.abs(went - 300) <= 1 : went > 40, went)
        const id = l.anchorId
        verify(id !== 0)
        const most = strayed(c, id, () => { history.record(notice(201, "newer")); wait(400) })
        verify(most < 1, most)
    }
    // hidden, no frame follows: the next opening starts at the newest, and its first does.
    function test_unfollowed_while_hidden() {
        fill(40, 20)
        const c = make(), l = list(c)
        read(c, 740)
        c.keyed = false
        c.isOpen = false
        tryVerify(() => !c.mapped)
        history.forget(38)
        history.record(notice(200, "new"))
        row(c, l.anchorId || 200).y += 10
        l.astray = true
        wait(300)
        c.isOpen = true
        tryVerify(() => c.usable && !c.busy)
        compare(l.astray, false)
        compare(l.contentY, l.start)
        let frames = 0
        const count = () => frames++
        wait(1000)
        c.afterAnimating.connect(count)
        wait(300)
        c.afterAnimating.disconnect(count)
        compare(frames, 0)
    }

    // rows come, go and change places all over the list while it is scrolled:
    // a scroll from inside qt's layout freed the row being placed, and crashed.
    // most runs of this did (run.ts marks what is freed), not all.
    function test_nothing_scrolls_inside_a_layout() {
        const line = (id, app, body) => Object.assign(notice(id, "app" + app), { body: body, actions: [] })
        for (let i = 1; i <= 14; i++) history.record(line(i, i - 1, "one line"))
        const c = make(), l = list(c)
        c.isOpen = true
        tryVerify(() => c.usable && !c.busy)
        wait(30)
        let roll = 7, last = 14
        const below = n => { roll = roll * 48271 % 2147483647; return Math.floor(roll / 2147483647 * n) }
        for (let k = 0; k < 150; k++) {
            const all = history.entries, any = () => all[below(all.length)]
            switch (below(5)) {
            case 0: history.record(line(any().id, below(5), "one line")); break
            case 1: if (all.length > 9) history.forget(any().id); break
            case 2: history.record(line(++last, below(5), below(2) ? "a body that wraps over to a second line of text, and then some" : "one")); break
            case 3: c.setExpanded(any().key, below(2) === 0); break
            case 4: c.scrollTo(below(1000) / 1000 * Math.max(0, l.end - l.start)); break
            }
            if (below(2)) wait(below(3) * 16)
        }
        tryVerify(() => !c.busy && !l.astray)
        const held = l.rowItems().find(r => r && r.eid === l.anchorId)
        if (held) fuzzyCompare(held.y + l.anchorOffset, l.contentY, 1)
    }
}
