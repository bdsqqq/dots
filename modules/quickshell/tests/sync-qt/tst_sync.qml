// what a press on the detail card sends. turning tailscale off cuts remote
// access, so nothing goes out before the question is answered.
import QtQuick
import QtTest
import "controls" as Controls
import "verticals/Logic.js" as Logic

Item {
    id: scene
    width: 400
    height: 900

    QtObject {
        id: registry
        property var book: Logic.emptyBook
        property var avail: ({})
        property var sent: []
        function detail(id, note, seen, scope) { return Logic.detailOf(book, id, avail[id], note, seen, scope) }
        function show(id, state) {
            const next = {}
            next[id] = Logic.adoptIn(id, state, 1)
            avail = next
            sent = []
        }
        function hold(id, key, on) {}
        function failureFor(id) { return null }
        function status(request) { return "{}" }
        function invoke(id, op, input) { sent = sent.concat([op + " " + JSON.stringify(input)]); return { accepted: id + "-1" } }
        function detailRun(prev, action, choice, result, prior) { return Logic.detailRun(prev, action, choice, result, prior) }
        function detailSettled(phase, live) { return Logic.detailSettled(phase, live) }
    }

    Controls.DetailCard {
        id: card
        width: 360
        registry: registry
        vertical: "tailscale"
    }

    // every visible item the test accepts, depth first.
    function all(item, accept, out) {
        for (let i = 0; i < item.children.length; i++) {
            const c = item.children[i]
            if (!c.visible) continue
            if (accept(c)) out.push(c)
            all(c, accept, out)
        }
        return out
    }
    readonly property var isSwitch: i => i.toggled !== undefined && i.checked !== undefined
    function button(label) { return all(card, i => i.picked !== undefined && i.label === label, [])[0] ?? null }
    function row(label) { return all(card, i => i.selected !== undefined && i.label === label, [])[0] ?? null }

    TestCase {
        name: "Tailscale"
        when: windowShown

        function on(phase, exit) {
            return { live: true, phase: phase, tailnet: "made-up.example", exit: exit, at: 1, done: "",
                nodes: [{ id: "x1", key: "nFakeLamp", name: "lamp", online: true }] }
        }

        function init() { card.vertical = "tailscale" }

        function test_off_asks_first() {
            registry.show("tailscale", on("on", ""))
            wait(50)
            const s = all(card, isSwitch, [])
            compare(s.length, 1)
            mouseClick(s[0])
            wait(50)
            compare(registry.sent, [])
            mouseClick(button("Cancel"))
            wait(50)
            compare(registry.sent, [])
            compare(button("Turn off"), null)
            mouseClick(all(card, isSwitch, [])[0])
            wait(50)
            mouseClick(button("Turn off"))
            compare(registry.sent, ["setConnected false"])
        }

        function test_on_goes_at_once() {
            registry.show("tailscale", on("off", ""))
            wait(50)
            const s = all(card, isSwitch, [])
            compare(s.length, 1)
            mouseClick(s[0])
            compare(registry.sent, ["setConnected true"])
        }

        function test_exit_node() {
            registry.show("tailscale", on("on", "x1"))
            wait(50)
            mouseClick(row("None"))
            compare(registry.sent, ['setExitNode ""'])
        }

        function test_nothing_to_switch() {
            for (const phase of ["login", "approval", "taken", "starting", "gone", "silent", "odd"]) {
                registry.show("tailscale", on(phase, ""))
                wait(20)
                compare(all(card, isSwitch, []).length, 0, phase)
            }
        }
    }

    TestCase {
        name: "Syncthing"
        when: windowShown

        function state(phase, paused) {
            return { live: true, phase: phase, percent: 40, failed: 0, paused: paused, devices: 2, online: 1, at: 1, sent: "", done: "",
                folders: [{ id: "f1", key: "fake", name: "notes", phase: "synced", percent: 99, items: 0, error: "", need: 0, size: 1 }] }
        }
        function init() { card.vertical = "syncthing" }

        function test_the_switch_pauses_and_resumes() {
            registry.show("syncthing", state("synced", false))
            wait(50)
            mouseClick(all(card, isSwitch, [])[0])
            compare(registry.sent, ["setPaused true"])
            registry.show("syncthing", state("paused", true))
            wait(50)
            mouseClick(all(card, isSwitch, [])[0])
            compare(registry.sent, ["setPaused false"])
        }

        function test_look_now() {
            registry.show("syncthing", state("synced", false))
            wait(50)
            mouseClick(row("Look for changes now"))
            compare(registry.sent, ["rescan null"])
        }

        function test_nothing_to_switch() {
            for (const phase of ["gone", "silent", "refused", "odd"]) {
                registry.show("syncthing", state(phase, false))
                wait(20)
                compare(all(card, isSwitch, []).length, 0, phase)
                compare(row("Look for changes now"), null, phase)
            }
        }
    }
}
