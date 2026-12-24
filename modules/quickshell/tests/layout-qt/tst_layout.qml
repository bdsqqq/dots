// what a press on a hosted vertical sends, and what is claimed of it: the same
// as in a card of its own.
import QtQuick
import QtTest
import "controls" as Controls
import "verticals/Logic.js" as Logic

Item {
    id: scene
    width: 400
    height: 900

    QtObject {
        id: reg
        property var book: Logic.emptyBook
        property var avail: ({})
        property var sent: []
        property var held: []
        property string refuse: ""
        // the same with their keys, "id key".
        property var keys: []
        function detail(id, note, seen, scope) { return Logic.detailOf(book, id, avail[id], note, seen, scope) }
        function sign(id) { return Logic.signOf(id, avail[id]) }
        function show(id, state) {
            const next = Object.assign({}, avail)
            next[id] = Logic.adoptIn(id, state, 1)
            avail = next
        }
        function hold(id, key, on) { keys = keys.filter(k => k !== id + " " + key).concat(on ? [id + " " + key] : []); held = held.filter(k => k !== id).concat(on ? [id] : []) }
        function failureFor(id) { return null }
        function status(request) { return JSON.stringify({ phase: "applied" }) }
        function invoke(id, op, input) {
            sent = sent.concat([id + " " + op + " " + JSON.stringify(input)])
            return refuse !== "" ? { error: refuse } : { accepted: id + "-1" }
        }
        function rangeCall(id, key, fraction, scope) { return Logic.rangeCall(id, key, avail[id], fraction, scope) }
        function detailRun(prev, action, choice, result, prior) { return Logic.detailRun(prev, action, choice, result, prior) }
        function detailSettled(phase, live) { return Logic.detailSettled(phase, live) }
    }

    Loader {
        id: loader
        active: false
        sourceComponent: Controls.Guests {
            width: 360
            registry: reg
            ids: ["mic", "night"]
            newHoldKey: scene.newKey
        }
    }
    Controls.Signs {
        id: signs
        y: 860
        registry: reg
        ids: ["mic", "night"]
    }

    function all(item, test, found) {
        if (!item.visible) return found
        if (test(item)) found.push(item)
        for (const child of item.children) all(child, test, found)
        return found
    }
    readonly property var isSwitch: i => i.toggled !== undefined && i.checked !== undefined
    property int keys: 0
    function newKey() { return "key-" + ++keys }
    // the hosted cards, in order.
    function card(n) { return all(loader.item, i => i.hosted === true, [])[n] }
    function switchOf(n) { return all(card(n), isSwitch, [])[0] }
    function row(n, label) { return all(card(n), i => i.selected !== undefined && i.label === label, [])[0] ?? null }
    function says(n, text) { return all(card(n), i => i.text === text, []).length > 0 }

    function mic(known) {
        reg.show("mic", { backend: true, sources: [{ node: 56, name: "a", gen: 1, label: "Built-in" }, { node: 57, name: "b", gen: 2, label: "Headset" }], current: 1,
            known: Object.assign({ muted: null, unread: false, unsure: false, confirmed: [] }, known) })
    }
    function night(state) {
        reg.show("night", Object.assign({ unsupported: false, on: false, busy: false, wanted: false, warmth: 50, kelvin: 0, missing: [], note: "", told: false }, state))
    }

    TestCase {
        name: "Hosted"
        when: windowShown

        function init() {
            reg.refuse = ""
            mic({ muted: false })
            night({})
            loader.active = true
            waitForRendering(scene)
            reg.sent = []
        }
        function cleanup() { loader.active = false }

        function test_no_way_back_out_of_a_part() {
            for (const n of [0, 1]) compare(all(card(n), i => i.Accessible && i.Accessible.name === "back", []).length, 0)
        }
        function test_the_microphone_is_named_and_muted() {
            verify(says(0, "Default microphone"))
            verify(switchOf(0).checked)
            verify(says(0, "On"))
            const id = reg.avail.mic.state.current.id
            mouseClick(switchOf(0))
            compare(reg.sent, ["mic setMuted " + JSON.stringify({ id: id, muted: true })])
        }
        function test_muted_opens_only_by_its_own_switch() {
            mic({ muted: true })
            verify(!switchOf(0).checked)
            verify(says(0, "Muted"))
            mouseClick(switchOf(1))
            compare(reg.sent, ["night setEnabled true"], "the other switch is the other one's")
            reg.sent = []
            mouseClick(switchOf(0))
            compare(reg.sent, ["mic setMuted " + JSON.stringify({ id: reg.avail.mic.state.current.id, muted: false })])
        }
        function test_unknown_is_never_muted_data() {
            return [
                { tag: "checking", known: {}, word: "Checking…", mutes: 0 },
                { tag: "can't tell", known: { unsure: true }, word: "Can't tell", mutes: 1 }
            ]
        }
        function test_unknown_is_never_muted(data) {
            mic(data.known)
            verify(says(0, data.word))
            verify(!says(0, "Muted"))
            // R4: nor on.
            compare(all(card(0), isSwitch, []).length, 0)
            compare(signs.shown.length, 0)
            compare(row(0, "Mute") !== null, data.mutes === 1)
            if (data.mutes === 0) return
            wait(50)
            mouseClick(row(0, "Mute"))
            compare(reg.sent, ["mic setMuted " + JSON.stringify({ id: reg.avail.mic.state.current.id, muted: true })])
        }
        function test_a_mute_on_its_way_keeps_its_switch() {
            mic({ asked: true })
            verify(switchOf(0).checked && switchOf(0).disabled)
        }
        function test_no_microphone_says_so() {
            reg.show("mic", { backend: true, sources: [], current: 0, known: {} })
            compare(all(card(0), isSwitch, []).length, 0)
            verify(says(0, "unavailable · No microphone"))
        }
        function test_the_mark_is_there_only_while_surely_muted() {
            compare(signs.shown.length, 0)
            mic({ muted: true })
            compare(signs.shown.map(s => s.symbol), ["microphone.slash.fill"])
            verify(signs.visible)
            mic({ muted: false })
            verify(!signs.visible)
        }
        function test_an_input_is_picked_and_the_card_stays() {
            mouseClick(row(0, "Headset"))
            compare(reg.sent.length, 1)
            verify(reg.sent[0].indexOf("mic selectInput ") === 0)
            reg.book = Object.assign({}, reg.book)
            wait(50)
            verify(loader.item !== null && card(0) !== undefined)
        }
        function test_a_refusal_says_so_under_its_own_name() {
            reg.refuse = "stale"
            mouseClick(switchOf(0))
            verify(says(0, "The microphone changed, try again"))
            verify(!says(1, "The microphone changed, try again"))
        }
        function test_night_and_its_warmth() {
            verify(!switchOf(1).checked)
            mouseClick(switchOf(1))
            compare(reg.sent, ["night setEnabled true"])
            night({ on: true, wanted: true, kelvin: 4600, missing: ["DP-1"] })
            verify(switchOf(1).checked)
            verify(says(1, "Can't be tinted"))
            reg.sent = []
            const slider = all(card(1), i => i.changeEnd !== undefined, [])[0]
            slider.changeEnd(1)
            compare(reg.sent, ["night setWarmth 100"])
        }
        function test_night_that_failed_says_why_and_isnt_on() {
            night({ note: "The screen refused the tint" })
            verify(!switchOf(1).checked)
            verify(says(1, "The screen refused the tint"))
        }
        // R1: the next card's guests come before the last one's go.
        function test_each_holds_for_itself() {
            loader.active = false
            tryVerify(() => reg.held.length === 0)
            reg.keys = []
            const one = guests.createObject(scene, { registry: reg, ids: ["mic"], newHoldKey: scene.newKey })
            const two = createTemporaryObject(guests, scene, { registry: reg, ids: ["mic", "night"], newHoldKey: scene.newKey })
            one.destroy()
            wait(50)
            compare(reg.keys.map(k => k.split(" ")[0]), ["mic", "night"])
            two.ids = ["night"]
            wait(50)
            compare(reg.keys.map(k => k.split(" ")[0]), ["night"])
        }
        Component { id: guests; Controls.Guests { width: 360 } }
        // S2: the screen a key names can be gone by the release.
        function test_released_with_the_key_it_was_taken_with() {
            reg.keys = []
            const c = createTemporaryObject(host, scene, { holdKey: "one", vertical: "night" })
            compare(reg.keys, ["night one"])
            c.holdKey = "two"
            c.vertical = "mic"
            compare(reg.keys, ["mic two"])
            c.holdKey = "three"
            c.destroy()
            wait(50)
            compare(reg.keys, [])
        }
        // S3: an output that takes its time, then `controls detail mic`.
        function test_a_choice_settling_leaves_a_newer_request_open() {
            for (const again of [false, true]) {
                const c = createTemporaryObject(host, scene, { vertical: "mic" })
                let backs = 0
                c.back.connect(() => backs++)
                c.run({ op: "selectInput", input: "x" }, true)
                if (again && "asked" in c) c.asked = { id: "mic" }
                reg.book = Object.assign({}, reg.book)
                wait(50)
                compare(backs, again ? 0 : 1)
            }
        }
        Component { id: host; Controls.DetailCard { width: 360; registry: reg } }
        function test_held_while_shown() {
            verify(reg.held.indexOf("mic") >= 0 && reg.held.indexOf("night") >= 0)
            loader.active = false
            tryVerify(() => reg.held.length === 0)
        }
    }
}
