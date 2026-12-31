// what takes a press and what is held while the control center's layers come,
// cover each other and go: ControlCenter.qml offscreen with the real cards
// (controls/DetailCard.qml, DisplaysList.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import "design" as Design
import "verticals/Logic.js" as Verticals

TestCase {
    id: test
    name: "layers"
    when: windowShown
    width: 100
    height: 100
    visible: true

    property var panel: null
    property var registry: null
    property bool wanted: false
    // each time the panel is asked to come or go.
    property int asked: 0

    Component { id: panelType; ControlCenter {} }
    Component {
        id: registryType
        Registry {
            // "id key" of every hold that is on, and what was done wrong with one.
            property var held: ({})
            property var wrong: []
            property var book: null
            function hold(id, key, on) {
                const k = id + " " + key
                if (on) held[k] = true
                else if (held[k]) delete held[k]
                else wrong.push("released twice: " + k)
            }
            function holds(id) { return Object.keys(held).filter(k => k.indexOf(id + " ") === 0 && k.indexOf(" card:") < 0) }
            function status(request) { return "null" }
            function detail(id, note, seen, scope) {
                return { id: id, title: id, status: "ready", reason: "", note: "", empty: "", actions: [],
                    toggle: { on: true, busy: false, target: id, action: { op: "setEnabled", input: false } }, sections: [] }
            }
        }
    }

    function init() {
        wanted = false
        registry = registryType.createObject(test, { displaysList: [
            { output: "eDP-1", label: "built-in", builtin: true, enabled: true, brightness: null, percent: -1, detail: "" },
            { output: "HDMI-A-1", label: "desk", builtin: false, enabled: true, brightness: null, percent: -1, detail: "" }
        ] })
        panel = panelType.createObject(null, { screen: Qt.application.screens[0], registry: registry })
        panel.closeRequested.connect(() => set(false))
        wait(20)
    }
    function cleanup() {
        const was = registry
        panel.destroy()
        wait(30)
        compare(Object.keys(was.held).join(), "", "nothing stays held")
        compare(was.wrong.join(), "")
        was.destroy()
        wait(20)
        compare(Design.Motion.active, 0)
    }
    function set(open) { asked++; wanted = open; panel.isOpen = open }
    function backdrop() { return find(panel.contentItem, i => "mipmap" in i) }
    function whole() { return find(panel.contentItem, i => "shown" in i && "edge" in i) }
    function find(item, is) {
        if (is(item)) return item
        for (let i = 0; i < item.children.length; i++) {
            const got = find(item.children[i], is)
            if (got) return got
        }
        return null
    }
    function hasInput() {
        return panel.wlr_keyboardFocus !== WlrKeyboardFocus.None || panel.mask.item.width > 0 || outside().visible
    }
    function outside() { for (const w of panel.data) if (w && w.wlr_namespace === "quickshell-outside") return w; return null }
    function layers() { return panel.cards.layers }
    function settled() { return panel.slide.still && layers().every(l => l.sheet.still) }
    function open() {
        set(true)
        backdrop().landed = true
        tryVerify(settled)
        wait(30)
    }
    function show(id, slot) {
        panel.openDetail(id, slot)
        tryVerify(() => settled() && panel.topView === id)
        wait(30)
    }
    function press(x, y, window) {
        const w = window ? window.contentItem : panel.ground
        const t = touchEvent(w)
        t.press(1, w, x, y).commit()
        return { up: () => t.release(1, w, x, y).commit(), to: (nx, ny) => { t.move(1, w, nx, ny).commit(); x = nx; y = ny } }
    }
    function centre(item) { return item.mapToItem(panel.ground, item.width / 2, item.height / 2) }
    readonly property var disc: ({ x: 64, y: 58 })

    // ── S1: what is not drawn yet takes nothing.
    function test_a_tap_opened_panel_takes_nothing_undrawn() {
        set(true)
        backdrop().landed = true
        compare(whole().opacity, 0)
        verify(!hasInput(), "not a frame of it is there")
        tryVerify(() => hasInput(), 500)
        verify(whole().opacity > 0)
        verify(!settled(), "as it arrives, not after")
        tryVerify(settled)
        set(false)
        tryVerify(() => !panel.visible)
        // by a key it is all there.
        panel.keyed = true
        set(true)
        backdrop().landed = true
        verify(hasInput() && whole().opacity === 1)
    }

    // ── S2: a press belongs to the layer it began on.
    function test_a_covered_control_lets_go_data() {
        return [{ tag: "at once", ms: 0 }, { tag: "covered", ms: 700 }, { tag: "uncovered again", ms: 0, back: true }]
    }
    function test_a_covered_control_lets_go(d) {
        open()
        const f = press(disc.x, disc.y)
        panel.openDetail("bluetooth", "connectivity")
        wait(d.ms)
        if (d.back) {
            panel.goBack()
            tryVerify(() => !panel.expansionLayer.active)
            wait(20)
        }
        f.up()
        wait(20)
        compare(JSON.stringify(registry.calls), "[]")
        compare(panel.topView, d.back ? "" : "bluetooth")
        panel.closeExpansion()
        tryVerify(() => !panel.expansionLayer.active)
        // and it works again.
        press(disc.x, disc.y).up()
        compare(registry.calls.length, 1)
    }
    function test_a_covered_slider_lets_go() {
        open()
        const s = find(panel.contentItem, i => "tickSnapShare" in i && i.visible)
        const p = centre(s)
        const f = press(p.x, p.y)
        for (let i = 1; i <= 6; i++) { wait(16); f.to(p.x + i * 8, p.y) }
        verify(s.pressed)
        panel.openDetail("bluetooth", "connectivity")
        verify(!s.pressed)
        f.to(p.x + 80, p.y)
        f.up()
        wait(400)
        compare(JSON.stringify(registry.calls), "[]")
        compare(s.visualValue, 0.5)
    }
    function test_a_covered_card_lets_go() {
        open()
        panel.openGroup()
        tryVerify(settled)
        wait(30)
        const p = centre(find(panel.expansionLayer, i => i.label === "wifi" && "holdEnabled" in i))
        const f = press(p.x, p.y)
        panel.push("bluetooth")
        f.up()
        wait(600)
        compare(JSON.stringify(registry.calls), "[]")
        compare(panel.topView, "bluetooth")
        // its switch, with another over that.
        tryVerify(settled)
        const s = centre(find(layers()[0].body, i => "minHitWidth" in i && i.visible))
        const g = press(s.x, s.y)
        panel.push("mic")
        g.up()
        compare(JSON.stringify(registry.calls), "[]")
        compare(panel.topView, "mic")
    }
    // beside the tiles, off the panel's window, beside a card.
    function test_a_tap_outside_is_for_what_was_open_data() { return [{ tag: "below" }, { tag: "outside" }, { tag: "card" }] }
    function test_a_tap_outside_is_for_what_was_open(d) {
        open()
        if (d.tag === "card") show("sound", "sound")
        const f = d.tag === "outside" ? press(300, 400, outside()) : press(200, 780)
        if (d.tag === "card") panel.push("mic")
        else panel.openDetail("bluetooth", "connectivity")
        f.up()
        wait(20)
        verify(wanted)
        verify(panel.expansionLayer.shown)
        compare(panel.topView, d.tag === "card" ? "mic" : "bluetooth")
        tryVerify(settled)
        // one of its own goes to it.
        if (d.tag === "outside") press(300, 400, outside()).up()
        else press(200, 780).up()
        verify(wanted)
        compare(panel.expanded, d.tag === "card" ? "sound" : "")
        compare(views(), d.tag === "card" ? "sound|1" : "|0")
    }
    function test_a_tap_beside_a_card_leaves_the_next_request() {
        open()
        show("sound", "sound")
        const f = press(200, 780)
        panel.openDetail("bluetooth", "connectivity")
        f.up()
        compare(panel.expanded, "connectivity")
        tryVerify(() => settled() && panel.topView === "bluetooth")
    }

    // ── S3
    function test_a_card_after_a_card_keeps_its_hold_data() {
        return [{ tag: "wifi after bluetooth", a: ["bluetooth"], b: ["wifi"] }, { tag: "bluetooth after wifi", a: ["wifi"], b: ["bluetooth"] },
            { tag: "from another tile", a: ["sound", "sound"], b: ["wifi"] }, { tag: "the displays list", a: ["sound", "sound"], b: ["displays", "display"], holds: "display" }]
    }
    function test_a_card_after_a_card_keeps_its_hold(d) {
        open()
        show(...d.a)
        show(...d.b)
        wait(50)
        compare(registry.holds(d.holds ?? d.b[0]).length, 1, JSON.stringify(registry.held))
        if (!d.holds) compare(registry.holds(d.a[0]).length, 0)
        panel.goBack()
        tryVerify(() => !panel.expansionLayer.active)
        wait(20)
        compare(registry.holds(d.holds ?? d.b[0]).length, 0)
    }

    // ── S4
    function test_an_unplugged_display_does_not_come_back() {
        open()
        show("displays", "display")
        panel.push("displays:HDMI-A-1")
        tryVerify(settled)
        const from = layers()[0].source
        registry.displaysList = [registry.displaysList[0]]
        compare(panel.topView, "displays")
        // on its former row, while the card goes back into it.
        press(from.x + 20, from.y + 5).up()
        compare(panel.topView, "displays")
        panel.push("displays:HDMI-A-1")
        compare(panel.topView, "displays", "nor asked for by name")
        tryVerify(() => layers().length === 1)
    }

    // ── the first Escape after a key opened it. offscreen every window that
    // shows is activated, the catcher after the panel, and takes the key; on niri
    // it asks for no keyboard (../edge-vm has that).
    function test_the_first_escape() {
        for (let i = 0; i < 8; i++) {
            panel.keyed = true
            set(true)
            backdrop().landed = true
            compare(panel.wlr_keyboardFocus, WlrKeyboardFocus.Exclusive, "asked for at once")
            compare(outside().wlr_keyboardFocus, WlrKeyboardFocus.None)
            panel.requestActivate()
            wait(20)
            keyClick(Qt.Key_Escape)
            verify(!wanted, "round " + i)
            wait(i % 4 * 5)
        }
    }

    // ── how often a vertical is read (../../verticals/watch.ts): seldom for a tile
    // at rest, often for any card of it, covered or not, and never with nothing up.
    function pace(id) {
        const keys = Object.keys(registry.held).filter(k => k.indexOf(id + " ") === 0).map(k => k.slice(id.length + 1))
        return keys.length === 0 ? "off" : Verticals.watchTiles(keys) ? "seldom" : "often"
    }
    function test_a_covered_card_is_read_as_an_open_one() {
        open()
        compare(["mic", "battery", "wifi"].map(pace).join(), "seldom,seldom,off")
        show("mic", panel.slotFor("mic"))
        compare(pace("mic"), "often")
        panel.push("battery")
        tryVerify(settled)
        compare(["mic", "battery"].map(pace).join(), "often,often", "the one under it too")
        panel.goBack()
        tryVerify(settled)
        compare(["mic", "battery"].map(pace).join(), "often,seldom")
        panel.goBack()
        tryVerify(() => settled() && !panel.expansionLayer.active)
        compare(pace("mic"), "seldom", "its tile again")
        // in another's card, which is then covered by one of its own.
        show("sound", "sound")
        compare(pace("mic"), "often")
        panel.push("mic")
        tryVerify(settled)
        panel.goBack()
        tryVerify(settled)
        compare(pace("mic"), "often", "its host's still shows it")
        panel.push("mic")
        tryVerify(settled)
        set(false)
        tryVerify(() => !panel.visible)
        wait(50)
        compare(Object.keys(registry.held).join(), "")
        // and by a key, mid-way up.
        panel.keyed = true
        open()
        panel.openDetail("mic", panel.slotFor("mic"))
        panel.push("battery")
        wait(40)
        set(false)
        tryVerify(() => !panel.visible)
        wait(50)
        compare(Object.keys(registry.held).join(), "")
        compare(registry.wrong.join(), "")
    }

    // ── any order of all of it.
    property int seed: 1
    function random(n) { seed = seed * 48271 % 2147483647; return Math.floor(seed / 2147483647 * n) }
    // the layer a press would be for: which card, or the panel, of this showing.
    function topLayer() {
        const l = layers()
        for (const card of l) if (card.active) return card
        return panel
    }
    // the cards asked for, one still waiting for its place included, also the first:
    // that comes by itself once the last one is back in its tile.
    function views() { return panel.wantedRoute.join() + "|" + (layers().filter(l => l === panel.expansionLayer ? panel.expanded !== "" : l.shown).length + (panel.cards.next === "" ? 0 : 1)) }
    function state() { return [wanted, registry.calls.length, panel.expanded, views()].join(" ") }
    function rules(what) {
        if (hasInput()) verify(whole().opacity > 0, what + ": input at zero opacity")
        for (const l of layers()) if (l.active && l.shown) {
            const view = l === panel.expansionLayer ? panel.shownView : ""
            if (view === "wifi" || view === "bluetooth" || view === "sound") verify(registry.holds(view).length > 0, what + ": " + view + " lost its hold, " + JSON.stringify(registry.held))
        }
        compare(registry.wrong.join(), "", what)
    }
    function test_any_order_data() { const out = []; for (let i = 1; i <= 12; i++) out.push({ tag: "seed " + i, seed: i * 7919 }); return out }
    function test_any_order(d) {
        seed = d.seed
        const log = []
        let f = null, on = null, at = 0
        const all = registry.displaysList
        const did = what => { log.push(what); rules(log.join(", ")) }
        const up = () => {
            const mine = on === topLayer() && at === asked
            const was = state()
            f.up()
            f = null
            if (!mine) compare(state(), was, log.join(", ") + ", up: not its layer any more")
            did("up")
        }
        for (let i = 0; i < 60; i++) {
            // mostly a press, what covers or uncovers its layer, and the release.
            const k = !wanted ? 0 : random(3) === 0 ? random(8) : f ? [2, 5, 6, 8, 8][random(5)] : 8
            if (k <= 1) {
                panel.keyed = random(2) === 0
                set(!wanted)
                if (wanted) backdrop().landed = true
                did((panel.keyed ? "key " : "tap ") + (wanted ? "open" : "close"))
            } else if (k <= 4 && wanted) {
                const id = ["wifi", "bluetooth", "sound", "displays", "group", "group"][random(6)]
                if (id === "group") panel.openGroup()
                else panel.openDetail(id)
                did("detail " + id)
            } else if (k === 5 && wanted) {
                const view = ["displays:HDMI-A-1", "mic", "displays:eDP-1"][random(3)]
                panel.push(view)
                did("push " + view)
            } else if (k === 6 && wanted) {
                panel.goBack()
                did("back")
            } else if (k === 7) {
                registry.displaysList = registry.displaysList.length > 1 ? [all[0]] : all
                did("displays " + registry.displaysList.length)
            } else if (f) up()
            else if (panel.mask.item.width > 0) {
                // on a cell's disc in the group, while that is what is there.
                if (panel.topView === "group" && random(2)) tryVerify(settled)
                const cell = panel.topView === "group" && settled() ? find(panel.expansionLayer, i => i.label === "wifi" && "holdEnabled" in i) : null
                const [x, y] = cell && random(3) ? [centre(cell).x, centre(cell).y] : [[disc.x, disc.y], [320, 58], [200, 780], [200, 300], [60, 120], [340, 60], [-1, 0]][random(7)]
                on = topLayer()
                at = asked
                f = x < 0 ? press(300, 400, outside()) : press(x, y)
                did("down " + x + "," + y)
            }
            const until = Date.now() + [0, 8, 40, 120, 300, 500][random(6)]
            while (Date.now() < until) {
                const mine = f && on === topLayer() && at === asked, calls = registry.calls.length, open = wanted
                wait(8)
                if (!mine) compare(registry.calls.length + " " + wanted, calls + " " + open, log.join(", ") + ": by nobody")
                rules(log.join(", "))
            }
        }
        if (f) up()
        tryVerify(settled)
        wait(60)
        rules(log.join(", ") + ", at rest")
    }
}
