// what a press on the detail card sends: turning tailscale off and pausing
// syncthing ask, so nothing goes out before that is answered. and what the
// providers hand to curl, and when they end one.
import QtQuick
import QtTest
import "controls" as Controls
import "verticals" as Verticals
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
            return { live: true, phase: phase, tailnet: "made-up.example", auto: false, exit: exit, at: 1, done: "",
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

        function state(phase, held) {
            return { live: true, phase: phase, percent: 40, failed: 0, held: held, devices: 2, online: 1, at: 1, done: "",
                folders: [{ id: "f1", key: "fake", name: "notes", phase: "synced", percent: 99, items: 0, error: "", need: 0, size: 1 }] }
        }
        function init() { card.vertical = "syncthing" }

        function test_pausing_asks_and_resuming_does_not() {
            registry.show("syncthing", state("synced", 0))
            wait(50)
            compare(all(card, isSwitch, []).length, 1)
            mouseClick(all(card, isSwitch, [])[0])
            wait(50)
            compare(registry.sent, [])
            mouseClick(button("Cancel"))
            wait(50)
            compare([registry.sent, button("Pause")], [[], null])
            mouseClick(all(card, isSwitch, [])[0])
            wait(50)
            mouseClick(button("Pause"))
            compare(registry.sent, ["setPaused true"])
            registry.show("syncthing", state("paused", 2))
            wait(50)
            compare(all(card, isSwitch, []).length, 1)
            mouseClick(all(card, isSwitch, [])[0])
            compare(registry.sent, ["setPaused false"])
        }

        function test_some_paused_can_be_resumed() {
            registry.show("syncthing", state("synced", 1))
            wait(50)
            mouseClick(row("Resume all"))
            compare(registry.sent, ["setPaused false"])
        }

        function test_look_now() {
            registry.show("syncthing", state("synced", 0))
            wait(50)
            mouseClick(row("Look for changes now"))
            compare(registry.sent, ["rescan null"])
        }

        function test_nothing_to_switch() {
            for (const phase of ["gone", "silent", "refused", "odd"]) {
                registry.show("syncthing", state(phase, 0))
                wait(20)
                compare(all(card, isSwitch, []).length, 0, phase)
                compare(row("Look for changes now"), null, phase)
            }
        }
    }

    Component { id: syncthingType; Verticals.SyncthingProvider {} }
    Component { id: tailscaleType; Verticals.TailscaleProvider {} }

    TestCase {
        name: "Curl"
        property var p: null
        property var stream: null
        property var reader: null
        property var writer: null

        function make(type) {
            p = createTemporaryObject(type, scene)
            const found = []
            for (let i = 0; i < p.data.length; i++) {
                if (p.data[i].starts !== undefined) found.push(p.data[i])
                if (p.data[i].content !== undefined)
                    p.data[i].content = '<configuration><gui enabled="true" tls="false"><address>127.0.0.1:1</address><apikey>made-up-key</apikey></gui></configuration>'
            }
            [stream, reader, writer] = found
        }
        // it ran and said this.
        function answer(curl, text) {
            curl.started()
            curl.stdout.text = text
            curl.end(0, 0)
        }
        function look() {
            answer(reader, '[{"id":"made-up-id","label":""}]\n=== 200\n{"connections":{"D":{"paused":false}}}\n=== 200\n')
            answer(reader, '{"state":"idle"}\n=== 200\n')
        }

        function test_a_pause_that_hangs_ends_with_its_request() {
            make(syncthingType)
            p.hold("card:test", true)
            p.dispatch("a", "setPaused", true)
            look() // the hold's own
            look()
            verify(writer.running)
            writer.started()
            const text = writer.lines.join("")
            verify(text.indexOf("system/pause") > 0 && text.indexOf("made-up-key") > 0)
            compare(/max-time = (\d+)/.exec(text)[1], "8")
            compare(JSON.stringify(writer.command), '["curl","-q","-K","-"]')
            p.hold("card:test", false)
            verify(!writer.stopped, "the request still waits")
            p.settled("a")
            verify(writer.stopped, "out of time")
            writer.end(15, 1)
            verify(!writer.running && stream.stopped)
        }

        function test_the_next_change_does_not_wait_for_a_hung_one() {
            make(syncthingType)
            p.dispatch("a", "rescan", null)
            look()
            writer.started()
            compare(/max-time = (\d+)/.exec(writer.lines.join(""))[1], "60")
            p.dispatch("b", "setPaused", true)
            verify(writer.stopped)
            look()
            writer.end(15, 1)
            verify(writer.running)
            compare(writer.starts, 2)
            // one that is over before its turn never runs.
            p.dispatch("c", "setPaused", true)
            look()
            p.settled("c")
            writer.end(15, 1)
            compare([writer.starts, writer.running], [2, false])
        }

        function test_a_device_is_named_on_stdin_only() {
            make(tailscaleType)
            p.dispatch("a", "setExitNode", Logic.opaqueId("x", ["nFakeLamp"]))
            answer(reader, '{"BackendState":"Running","Peer":{"k":{"ID":"nFakeLamp","DNSName":"lamp.x.","Online":true,"ExitNodeOption":true}}}' + Logic.tsMark + '{"ExitNodeID":"auto:any","AutoExitNode":"any"}' + Logic.tsMark)
            verify(writer.running)
            writer.started()
            verify(JSON.stringify(writer.command).indexOf("nFakeLamp") < 0)
            compare(JSON.parse(writer.lines.join("")), { ExitNodeID: "nFakeLamp", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true })
            compare(writer.stdinEnabled, false)
            p.settled("a")
            verify(writer.stopped)
        }

        function test_a_stream_that_talks_nonsense_is_replaced() {
            make(tailscaleType)
            p.hold("card:test", true)
            stream.stdout.read('{"State":6}')
            verify(!stream.stopped)
            stream.stdout.read("nonsense")
            verify(stream.stopped)
        }
    }
}
