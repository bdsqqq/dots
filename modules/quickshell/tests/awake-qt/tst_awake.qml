// keep awake's provider against a helper the test plays, and the detail
// card's header switch under a press. run by ./run.ts.
import QtQuick
import QtTest
import "controls" as Controls
import "verticals" as Verticals

Item {
    id: scene
    width: 400
    height: 600

    Component {
        id: providerType
        Verticals.AwakeProvider {
            property var failures: []
            onFailed: (request, reason) => failures = failures.concat([request + " " + reason])
        }
    }

    QtObject {
        id: registry
        property var book: ({})
        property bool on: true
        property var sent: []
        function detail(id, note, seen, scope) {
            return { id: id, title: "Keep Awake", status: "ready", reason: "", note: "", actions: [], sections: [], empty: "",
                toggle: { on: on, busy: false, target: String(!on), action: { op: "setEnabled", input: !on } } }
        }
        function hold(id, key, on) {}
        function failureFor(id) { return "" }
        function invoke(id, op, input) { sent = sent.concat([op + " " + input]); return { accepted: "awake-1" } }
        function detailRun(state, action, choice, result, prior) { return { submitted: "", seen: "", note: null } }
    }

    Controls.DetailCard {
        id: card
        width: 360
        registry: registry
        vertical: "awake"
    }

    function find(item, name) {
        for (const list of [item.children, item.data]) {
            for (let i = 0; list && i < list.length; i++) {
                if (list[i] && list[i][name] !== undefined) return list[i]
            }
        }
        for (let i = 0; item.children && i < item.children.length; i++) {
            const found = find(item.children[i], name)
            if (found) return found
        }
        return null
    }

    TestCase {
        name: "provider"
        property var p: null
        property var helper: null
        function init() {
            p = createTemporaryObject(providerType, scene)
            helper = scene.find(p, "starts")
        }
        function answer() { helper.stdout.read("held " + helper.lines[helper.lines.length - 1].trim()) }
        function on(request, op, target) { p.dispatch(request, op, target); answer() }

        function test_on_only_once_confirmed() {
            p.dispatch("a", "setEnabled", true)
            compare(helper.lines, ["0\n"])
            verify(!p.readback.on)
            answer()
            verify(p.readback.on)
            compare(p.readback.by, "a")
        }
        function test_a_lost_lock_is_off_with_nothing_running() {
            on("a", "setFor", 15)
            helper.end(1, 0)
            compare([p.readback.on, p.readback.holding, p.readback.lost, p.readback.until], [false, false, true, 0])
            compare(p.failures, ["a driver"])
        }
        function test_the_limit_ends_it_quietly() {
            on("a", "setFor", 15)
            helper.end(0, 0)
            compare([p.readback.on, p.readback.holding, p.readback.lost], [false, false, false])
            compare(p.failures, [])
        }
        function test_a_new_limit_keeps_the_old_until_confirmed() {
            on("a", "setFor", 15)
            p.dispatch("b", "setFor", 60)
            compare([p.readback.on, p.readback.by, p.readback.minutes, helper.starts], [true, "a", 15, 1])
            answer()
            compare([p.readback.on, p.readback.by, p.readback.minutes], [true, "b", 60])
        }
        function test_a_limit_ending_as_another_is_asked_for() {
            on("a", "setFor", 15)
            p.dispatch("b", "setFor", 60)
            helper.end(0, 0)
            compare([p.readback.on, helper.starts], [false, 2])
            answer()
            compare([p.readback.on, p.readback.by], [true, "b"])
        }
        function test_on_again_while_it_is_still_ending() {
            on("a", "setEnabled", true)
            p.dispatch("b", "setEnabled", false)
            verify(helper.stopped && !p.readback.on && p.readback.holding)
            p.dispatch("c", "setEnabled", true)
            helper.end(15, 1)
            compare(helper.starts, 2)
            answer()
            compare([p.readback.on, p.readback.by], [true, "c"])
            compare(p.failures, [])
        }
        function test_a_request_that_timed_out_holds_nothing() {
            p.dispatch("a", "setEnabled", true)
            p.settled("a")
            verify(helper.stopped)
            helper.end(15, 1)
            verify(!p.readback.on && !p.readback.holding)
        }
    }

    TestCase {
        name: "header switch"
        when: windowShown
        // turning it off, while the limit ends by itself under the finger.
        function test_a_press_keeps_what_it_was_for() {
            const s = scene.find(card, "endPress")
            registry.on = true
            registry.sent = []
            mousePress(s)
            registry.on = false
            wait(20)
            mouseRelease(s)
            compare(registry.sent, [])
            mouseClick(s)
            compare(registry.sent, ["setEnabled true"])
        }
    }
}
