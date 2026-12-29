// appearing is no change (primitives/Settled.qml): every frame a tile draws
// after it opens, or after its first reading, is the same one; a change after
// that moves.
import QtQuick
import QtTest
import "controlcenter" as Controlcenter

Item {
    QtObject {
        id: news
        property var views: ({})
        readonly property var loading: ({ title: "x", summary: "…", short: "…", symbol: "off", value: -1, ready: false, unset: false, toggle: null, range: null, actions: [] })
        function slot(id) { return views[id] ?? loading }
        function say(id, view) { views = Object.assign({}, views, { [id]: view }) }
    }
    function viewOf(on, percent) {
        const range = percent === undefined ? null : { percent: percent, min: 0, max: 100, target: "" }
        return { title: "x", summary: "", short: "", symbol: on ? "a.longer.name" : "off", value: range ? percent / 100 : -1, ready: true, unset: false,
            toggle: { on: on, busy: false, asks: false, target: "", action: { op: "set", input: !on } }, range: range, actions: [] }
    }

    Component {
        id: panel
        Window {
            id: win
            property string family: "disc"
            property string vertical: "a"
            property alias settling: holder.settling
            property alias slot: slot
            property var looks: []
            // out from under the pointer: hover is a change too.
            x: 1000; y: 1000
            width: 400; height: 120
            Item {
                id: holder
                property bool settling: false
                anchors.fill: parent
                Controlcenter.Slot {
                    id: slot
                    anchors.fill: parent
                    registry: news
                    vertical: win.vertical
                    family: win.family
                    live: win.visible
                }
            }
            onFrameSwapped: looks = looks.concat([look()])
            // all that moves, as drawn now.
            function look() {
                const out = []
                const walk = i => {
                    if (!i.visible) return
                    const n = v => Math.round(v * 1000) / 1000
                    if (i.activeFill !== undefined) for (const c of i.children) if (c.radius !== undefined) out.push("disc " + c.color + " " + n(c.opacity))
                    if (i.elapsed !== undefined) out.push("glyph " + (i.current ? i.current.width : "none") + (i.previous ? " replacing " + n(i.elapsed) : "") + (i.opacity < 1 ? " faded" : ""))
                    if (i.strength !== undefined) out.push("layer " + n(i.shown ?? i.strength) + " " + n(i.presence))
                    if (i.knobScale !== undefined) out.push("switch " + n(i.position) + " " + n(i.glass))
                    if (i.knobCenterX !== undefined) out.push("slider " + n((i.knobCenterX - i.thumbSize / 2) / i.usableWidth))
                    for (const c of i.children) walk(c)
                }
                walk(slot)
                return out.join(", ")
            }
        }
    }

    TestCase {
        id: test
        name: "Mount"
        when: windowShown

        function init() { news.views = ({}) }
        function make(family) { return createTemporaryObject(panel, test, { family: family }) }
        // what the frames of the next moment showed, each look once.
        function during(win, act) {
            win.looks = []
            act()
            // past the switch's spring, the slowest here.
            wait(1200)
            return win.looks.filter((l, i) => i === 0 || l !== win.looks[i - 1])
        }
        function still(win, act, has) {
            const looks = during(win, act)
            compare(looks.length, 1, looks.slice(0, 4).join("\n"))
            for (const h of has) verify(looks[0].includes(h), h + " in " + looks[0])
        }
        function moves(win, act, has) {
            const looks = during(win, act)
            verify(looks.length > 3, looks.join("\n"))
            for (const h of has) verify(looks[looks.length - 1].includes(h), h + " in " + looks[looks.length - 1])
            return looks
        }
        function shapes() {
            return [
                { tag: "disc", family: "disc", on: viewOf(true), off: viewOf(false), isOn: ["disc #0a84ff 1", "glyph 13"], isOff: ["disc #1fffffff 1", "glyph 3"] },
                { tag: "pill", family: "pill", on: viewOf(true), off: viewOf(false), isOn: ["disc #0a84ff 1", "glyph 13"], isOff: ["disc #1fffffff 1", "glyph 3"] },
                { tag: "switch", family: "card", on: viewOf(true), off: viewOf(false), isOn: ["glyph 13", "switch 1 0"], isOff: ["glyph 3", "switch 0 0"] },
                { tag: "slider", family: "card", on: viewOf(true, 80), off: viewOf(false, 20), isOn: ["glyph 13", "switch 1 0", "slider 0.8"], isOff: ["glyph 3", "switch 0 0", "slider 0.2"] }
            ]
        }

        function test_first_open_data() { return shapes() }
        function test_first_open(d) {
            const win = make(d.family)
            news.say("a", d.on)
            wait(50)
            still(win, () => win.visible = true, d.isOn)
        }
        function test_reopen_data() { return shapes() }
        function test_reopen(d) {
            const win = make(d.family)
            news.say("a", d.on)
            win.visible = true
            wait(300)
            win.visible = false
            news.say("a", d.off)
            wait(50)
            still(win, () => win.visible = true, d.isOff)
            win.visible = false
            news.say("a", d.on)
            still(win, () => win.visible = true, d.isOn)
        }
        // closed mid-change and opened at once: none of it is left to play.
        function test_reopen_mid_change_data() { return shapes() }
        function test_reopen_mid_change(d) {
            const win = make(d.family)
            news.say("a", d.off)
            win.visible = true
            wait(300)
            news.say("a", d.on)
            wait(50)
            win.visible = false
            wait(10)
            still(win, () => win.visible = true, d.isOn)
        }
        function test_reopen_mid_calm() {
            const win = make("disc")
            const busy = viewOf(true)
            busy.toggle.busy = true
            news.say("a", busy)
            win.visible = true
            wait(400)
            news.say("a", viewOf(true))
            wait(30)
            win.visible = false
            wait(10)
            still(win, () => win.visible = true, ["disc #0a84ff 1"])
            verify(!win.looks[0].includes("faded"), win.looks[0])
        }
        // tailscale before its first reading: a state, but no word on the toggle.
        function test_unset_is_no_reading_data() { return [{ tag: "pill", family: "pill" }, { tag: "card", family: "card" }] }
        function test_unset_is_no_reading(d) {
            const unset = symbol => Object.assign(viewOf(false), { unset: true, toggle: null, symbol: symbol })
            const win = make(d.family)
            news.say("a", unset("network"))
            win.visible = true
            wait(300)
            still(win, () => news.say("a", unset("network.slash")), ["glyph 13"])
        }
        // a glyph that can't be drawn isn't the last one.
        function test_no_such_symbol_data() { return [{ tag: "missing" }, { tag: "malformed" }] }
        function test_no_such_symbol(d) {
            const win = make("disc")
            news.say("a", viewOf(true))
            win.visible = true
            wait(300)
            during(win, () => news.say("a", Object.assign(viewOf(true), { symbol: d.tag })))
            verify(win.look().includes("glyph none"), win.look())
        }
        function test_first_reading_data() { return shapes() }
        function test_first_reading(d) {
            const win = make(d.family)
            win.visible = true
            wait(300)
            still(win, () => news.say("a", d.on), d.isOn)
        }
        function test_change_moves_data() { return shapes() }
        function test_change_moves(d) {
            const win = make(d.family)
            news.say("a", d.off)
            win.visible = true
            wait(300)
            const looks = moves(win, () => news.say("a", d.on), d.isOn)
            verify(looks.some(l => l.includes("replacing")), "the glyph is replaced")
            verify(moves(win, () => news.say("a", d.off), d.isOff).some(l => l.includes("replacing")))
            // and then nothing is drawn.
            win.looks = []
            wait(300)
            compare(win.looks.length, 0)
        }
        // muted while the volume moves, or put back at once: it is replaced
        // from there, all the way.
        function test_interrupted_glyph_data() {
            return [
                { tag: "value, then symbol", from: viewOf(true, 80), first: viewOf(true, 20), then: viewOf(false, 20), ends: "glyph 3" },
                { tag: "symbol and back", from: viewOf(true, 80), first: viewOf(false, 80), then: viewOf(true, 80), ends: "glyph 13" }
            ]
        }
        function test_interrupted_glyph(d) {
            failOnWarning(/binding loop/i)
            const win = make("card")
            news.say("a", d.from)
            win.visible = true
            wait(300)
            news.say("a", d.first)
            wait(60)
            const looks = moves(win, () => news.say("a", d.then), [d.ends])
            const at = looks.map(l => / replacing ([\d.]+)/.exec(l)).filter(m => m).map(m => Number(m[1]))
            verify(at.length > 3 && at[0] < 0.1 && at[at.length - 1] > 0.35, "replaced through " + at.join())
            verify(!looks[looks.length - 1].includes("replacing"), looks[looks.length - 1])
        }
        // right after the first reading, not only much later.
        function test_change_after_first_reading() {
            const win = make("disc")
            win.visible = true
            wait(100)
            news.say("a", viewOf(false))
            wait(60)
            moves(win, () => news.say("a", viewOf(true)), ["disc #0a84ff 1"])
        }
        function test_nobody_sees_it_yet() {
            const win = make("card")
            news.say("a", viewOf(false, 20))
            win.settling = true
            win.visible = true
            wait(100)
            still(win, () => { news.say("a", viewOf(true, 80)); win.settling = false }, ["switch 1 0", "slider 0.8"])
            moves(win, () => news.say("a", viewOf(false, 20)), ["switch 0 0", "slider 0.2"])
        }
        function test_another_vertical_data() { return shapes() }
        function test_another_vertical(d) {
            const win = make(d.family)
            news.say("a", d.off)
            news.say("b", d.on)
            win.visible = true
            wait(300)
            still(win, () => win.vertical = "b", d.isOn)
        }
    }
}
