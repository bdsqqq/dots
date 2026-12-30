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
        function invoke(id, op, input) { sent = sent.concat([[op, input]]); return { accepted: id + "-1" } }
        function detailRun(prev, action, choice, result, prior) { return Logic.detailRun(prev, action, choice, result, prior) }
        function detailSettled(phase, live) { return Logic.detailSettled(phase, live) }
        function rangeCall(id, key, fraction, scope) { return Logic.rangeCall(id, key, avail[id], fraction, scope) }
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
            compare(registry.sent, [["setConnected", false]])
        }

        function test_on_goes_at_once() {
            registry.show("tailscale", on("off", ""))
            wait(50)
            const s = all(card, isSwitch, [])
            compare(s.length, 1)
            mouseClick(s[0])
            compare(registry.sent, [["setConnected", true]])
        }

        function test_exit_node() {
            registry.show("tailscale", on("on", "x1"))
            wait(50)
            mouseClick(row("None"))
            compare(registry.sent, [["setExitNode", ""]])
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
            compare(registry.sent, [["setPaused", true]])
            registry.show("syncthing", state("paused", 2))
            wait(50)
            compare(all(card, isSwitch, []).length, 1)
            mouseClick(all(card, isSwitch, [])[0])
            compare(registry.sent, [["setPaused", false]])
        }

        function test_some_paused_can_be_resumed() {
            registry.show("syncthing", state("synced", 1))
            wait(50)
            mouseClick(row("Resume all"))
            compare(registry.sent, [["setPaused", false]])
        }

        function test_look_now() {
            registry.show("syncthing", state("synced", 0))
            wait(50)
            mouseClick(row("Look for changes now"))
            compare(registry.sent, [["rescan", null]])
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

    // a card stays while ipc turns it to another vertical, and a state changes
    // whenever it likes: a press runs only what it began on.
    TestCase {
        name: "Press"
        when: windowShown
        readonly property var tailscale: ({ live: true, phase: "on", tailnet: "made-up.example", auto: false, exit: "", at: 1, done: "",
            nodes: [{ id: "x1", key: "nFakeLamp", name: "lamp", online: true }] })
        readonly property var syncthing: ({ live: true, phase: "synced", percent: 40, failed: 0, held: 0, devices: 2, online: 1, at: 1, done: "",
            folders: [{ id: "f1", key: "fake", name: "notes", phase: "synced", percent: 99, items: 0, error: "", need: 0, size: 1 }] })
        function sound(current) {
            return { backend: true, current: current, heard: { node: current, muted: false, volume: 0.4 },
                sinks: [{ node: 41, name: "a", gen: 1, label: "Speakers" }, { node: 52, name: "b", gen: 2, label: "Headphones" }] }
        }
        function show(states) {
            const next = {}
            for (const id in states) next[id] = Logic.adoptIn(id, states[id], 1)
            registry.avail = next
            registry.sent = []
        }
        function pressed(item, change) {
            // A new scope can destroy the pressed delegate before release.
            const at = item.mapToItem(scene, item.width / 2, item.height / 2)
            mousePress(item)
            change()
            wait(50)
            mouseRelease(scene, at.x, at.y)
            wait(50)
        }

        // S6
        function test_a_question_is_its_own_verticals() {
            show({ tailscale: tailscale, syncthing: syncthing })
            card.vertical = "tailscale"
            wait(50)
            mouseClick(all(card, isSwitch, [])[0])
            wait(50)
            pressed(button("Turn off"), () => card.vertical = "syncthing")
            compare(registry.sent, [])
            compare(button("Pause"), null, "nobody asked to pause")
            card.vertical = "tailscale"
            wait(50)
            compare(button("Turn off"), null, "nor is the old question back")
        }
        // S8: the same confirmation sends setEnabled once; the last screen sleeps.
        function test_turn_off_sends_once_when_unplugged_mid_press() {
            const both = displays(["eDP-1", "DP-1"]), alone = displays(["eDP-1"])
            card.vertical = "displays"
            card.scope = "eDP-1"
            const ask = () => {
                show({ displays: both })
                wait(50)
                const switches = all(card, isSwitch, [])
                mouseClick(switches[switches.length - 1])
                wait(50)
                verify(button("Turn off"))
            }
            ask()
            pressed(button("Turn off"), () => {
                registry.avail = { displays: Logic.adoptIn("displays", alone, 1) }
            })
            compare(registry.sent, [["setEnabled", { on: false, output: "eDP-1" }]])
            show({ displays: both })
            wait(50)
            compare(button("Turn off"), null, "plugged in again, it isn't asked again")
            ask()
            show({ displays: both })
            wait(50)
            mouseClick(button("Turn off"))
            compare(registry.sent, [["setEnabled", { on: false, output: "eDP-1" }]])
            card.scope = ""
        }
        Component {
            id: displaysCard
            Controls.DisplaysList {
                width: 360
                registry: QtObject {
                    property var sent: []
                    property var displaysList: [{ output: "eDP-1" }, { output: "DP-1" }].map(r => Object.assign(r, { label: r.output, enabled: true, brightness: "none", percent: -1, detail: "" }))
                    property var displaysSwapConfirm: null
                    function stateOf(id) { return null }
                    function displaysRefreshDdc() {}
                    function gridText(id, mine, note) { return note }
                    function hold(id, key, on) {}
                    function invoke(id, op, input) { sent = sent.concat([op]); return { accepted: "x" } }
                }
            }
        }
        function test_the_swaps_question_goes_with_what_it_would_turn_off() {
            const c = createTemporaryObject(displaysCard, scene, { y: 450 })
            const reg = c.registry
            const off = () => all(c, i => i.picked !== undefined && i.label === "Turn off", [])[0]
            const question = () => ({ title: "Turn off Built-in?", detail: "", action: "Turn off" })
            const ask = () => {
                reg.displaysSwapConfirm = question()
                c.asking = reg.displaysSwapConfirm
                wait(50)
            }
            ask()
            pressed(off(), () => reg.displaysSwapConfirm = null)
            compare([reg.sent, c.asking], [[], null])
            ask()
            pressed(off(), () => reg.displaysSwapConfirm = question())
            compare(reg.sent, ["swap"], "the same one, read again")
        }
        // S9
        function test_a_second_finger_ends_the_press_data() {
            return [{ tag: "at once", at: 0 }, { tag: "after", at: 1 }, { tag: "lifted first", at: 2 }]
        }
        function test_a_second_finger_ends_the_press(data) {
            show({ tailscale: tailscale })
            card.vertical = "tailscale"
            wait(50)
            mouseClick(all(card, isSwitch, [])[0])
            wait(50)
            const b = button("Turn off")
            const t = touchEvent(b)
            t.press(0, b, 20, 18)
            if (data.at > 0) { t.commit(); wait(20); t.stationary(0) }
            t.press(1, scene, 380, 880).commit()
            wait(20)
            if (data.at === 2) {
                t.stationary(0).release(1, scene, 380, 880).commit()
                wait(20)
                t.release(0, b, 20, 18).commit()
            } else t.release(0, b, 20, 18).release(1, scene, 380, 880).commit()
            wait(50)
            compare(registry.sent, [])
            verify(button("Turn off"), "still asking")
            const alone = touchEvent(b)
            alone.press(2, b, 20, 18).commit()
            alone.release(2, b, 20, 18).commit()
            wait(50)
            compare(registry.sent, [["setConnected", false]])
        }
        function test_two_switches_with_the_same_call() {
            const night = { unsupported: false, on: false, busy: false, wanted: false, warmth: 50, kelvin: 0, missing: [], note: "", told: false }
            show({ dnd: { on: false }, night: night })
            compare([registry.avail.dnd.status, registry.avail.night.status], ["ready", "ready"])
            card.vertical = "dnd"
            wait(50)
            pressed(all(card, isSwitch, [])[0], () => card.vertical = "night")
            compare(registry.sent, [])
            mouseClick(all(card, isSwitch, [])[0])
            compare(registry.sent, [["setEnabled", true]])
        }

        // S7
        function test_mute_is_for_the_output_it_was_pressed_on() {
            card.vertical = "sound"
            show({ sound: sound(41) })
            wait(50)
            const s = all(card, isSwitch, [])[0]
            pressed(s, () => show({ sound: sound(52) }))
            compare(registry.sent, [])
            pressed(s, () => show({ sound: sound(52) }))
            compare(registry.sent, [["setMuted", true]], "a readback of the same one changes nothing")
        }
        function test_volume_is_for_the_output_it_was_pressed_on() {
            card.vertical = "sound"
            show({ sound: sound(41) })
            wait(50)
            pressed(all(card, i => i.changeEnd !== undefined, [])[0], () => show({ sound: sound(52) }))
            compare(registry.sent, [])
        }

        // the same, on what has no switch: a segment, and a display that is off.
        function displays(names) {
            const outputs = {}
            for (const n of names) outputs[n] = { name: n, make: "Made up", model: n, modes: [], logical: { x: 0, y: 0, width: 800, height: 500, scale: 1, transform: "Normal" } }
            return { backend: true, outputs: outputs, auto: "" }
        }
        function test_a_segment_is_for_the_display_it_was_pressed_on() {
            show({ displays: displays(["DP-1", "DP-2"]) })
            card.vertical = "displays"
            card.scope = "DP-1"
            wait(50)
            const named = i => i.Accessible && i.Accessible.name === "Scale 2×"
            const option = all(card, named, [])[0]
            verify(option)
            pressed(option, () => card.scope = "DP-2")
            compare(registry.sent, [])
            mouseClick(all(card, named, [])[0])
            compare(registry.sent.length, 1)
            card.scope = ""
        }
        Component {
            id: displayRow
            Controls.DisplayRow {
                width: 360
                y: 700
                registry: ({ stateOf: () => null })
                row: ({ output: "DP-1", label: "One", enabled: false, brightness: "none", percent: -1, detail: "off" })
            }
        }
        function test_turn_on_is_for_the_display_it_was_pressed_on() {
            const r = createTemporaryObject(displayRow, scene)
            const calls = []
            r.invoked.connect((id, op, input) => calls.push(input.output))
            waitForRendering(r)
            const b = all(r, i => i.Accessible && i.Accessible.name === "Turn on One", [])[0]
            pressed(b, () => r.row = Object.assign({}, r.row, { output: "DP-2" }))
            compare(calls, [])
            mouseClick(b)
            compare(calls, ["DP-2"])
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
        property var config: null
        function gui(port, key, enabled) {
            return `<configuration><gui enabled="${enabled ?? true}" tls="false"><address>127.0.0.1:${port}</address><apikey>${key}</apikey></gui></configuration>`
        }

        function make(type) {
            p = createTemporaryObject(type, scene)
            const found = []
            for (let i = 0; i < p.data.length; i++) {
                if (p.data[i].starts !== undefined) found.push(p.data[i])
                if (p.data[i].content !== undefined) {
                    config = p.data[i]
                    config.content = gui(1, "made-up-key")
                }
            }
            [stream, reader, writer] = found
        }
        // it ran and said this.
        function answer(curl, text) {
            curl.started()
            curl.stdout.text = text
            curl.end(0, 0)
        }
        // a whole read, in as many curls as it takes: each url gets its answer.
        function look(said = folders) {
            do {
                reader.lines = []
                reader.started()
                const asked = reader.lines.join("").split("\n").filter(l => l.startsWith("url"))
                const lists = asked.filter(l => /config\/folders/.test(l)).length
                reader.stdout.text = (lists ? said : "") + folder.repeat(asked.length - 2 * lists)
                reader.end(0, 0)
            } while (reader.running)
        }
        // the second read asks for the folders it knows along with their list.
        function test_a_known_folder_costs_no_second_curl() {
            make(syncthingType)
            p.hold("test", true)
            look()
            compare([reader.starts, p.readback.phase], [2, "synced"])
            p.hold("test", false)
            p.hold("test", true)
            look()
            compare([reader.starts, p.readback.phase], [3, "synced"])
            // it is gone, and the list has another: that one is asked for.
            for (const no of [404, 500]) {
                p.hold("test", false)
                p.hold("test", true)
                answer(reader, folders.replace("made-up-id", "other-" + no) + "no such folder\n=== " + no + "\n")
                verify(reader.running)
                reader.lines = []
                reader.started()
                verify(reader.lines.join("").includes("db/status?folder=other-" + no))
                reader.stdout.text = folder
                reader.end(0, 0)
                compare([p.readback.phase, p.readback.folders.length], ["synced", 1])
            }
        }
        readonly property string folders: '[{"id":"made-up-id","label":"","paused":false}]\n=== 200\n{"connections":{"D":{"paused":false,"connected":true}}}\n=== 200\n'
        readonly property string folder: '{"state":"idle","errors":0,"needBytes":0,"globalBytes":1,"needTotalItems":0}\n=== 200\n'
        readonly property string polled: '{"startTime":"monday"}\n=== 200\n[]\n=== 200\n'
        // what this curl was told last: "<port> <key>", "" for nothing.
        function told(curl) {
            const text = curl.lines.join("")
            curl.lines = []
            const urls = text.match(/127\.0\.0\.1:\d+/g) ?? []
            verify(urls.every(u => u === urls[0]), "one curl, two addresses")
            return urls.length === 0 ? "" : urls[0].split(":")[1] + " " + /X-API-Key: ([^"]*)"/.exec(text)[1]
        }

        // S13
        function test_settings_changed_between_two_openings() {
            make(syncthingType)
            p.hold("test", true)
            stream.started()
            reader.started()
            compare([told(stream), told(reader)], ["1 made-up-key", "1 made-up-key"])
            look()
            p.hold("test", false)
            stream.end(15, 1)
            config.content = gui(2, "another-key")
            told(reader)
            p.hold("test", true)
            stream.started()
            reader.started()
            compare([told(stream), told(reader)], ["2 another-key", "2 another-key"])
            p.hold("test", false)
            stream.end(15, 1)
            reader.end(15, 1)
            const starts = stream.starts + reader.starts
            for (const gone of [gui(2, "another-key", false), "", "<configuration>"]) {
                config.content = gone
                p.hold("test", true)
                p.dispatch("a", "setPaused", true)
                p.settled("a")
                p.hold("test", false)
                p.refresh()
                compare(p.readback.phase, "refused")
                compare([stream.starts + reader.starts, writer.starts], [starts, 0])
            }
        }

        // S13: while it's open: the next poll, the second half of a read, a change.
        function test_settings_changed_while_open() {
            make(syncthingType)
            p.hold("test", true)
            answer(stream, polled)
            told(stream)
            answer(reader, folders)
            told(reader)
            config.content = gui(2, "another-key")
            answer(stream, polled)
            told(stream)
            stream.started()
            compare(told(stream), "2 another-key")
            // half of this read came from the old one: it starts over.
            answer(reader, folder)
            told(reader)
            reader.started()
            verify(/config\/folders/.test(reader.lines.join("")))
            config.content = gui(2, "another-key", false)
            answer(stream, polled)
            verify(!stream.running)
            // between a curl's start and its telling.
            config.content = gui(3, "third-key")
            p.dispatch("a", "setPaused", true)
            config.content = ""
            told(reader)
            p.access()
            reader.started()
            compare(told(reader), "")
        }

        // R3
        function test_a_tile_at_rest_polls_long() {
            const news = polled.replace("[]", '[{"id":9}]')
            const asked = () => { stream.lines = []; stream.started(); return stream.lines.join("") }
            make(syncthingType)
            p.hold("card:test", true)
            stream.started()
            reader.started()
            answer(stream, polled)
            look()
            compare([p.readback.phase, p.readback.live, stream.running], ["synced", true, false], "read at once, then no hurry")
            // somebody opens its card.
            p.hold("test", true)
            verify(stream.running && reader.running && p.readback.live)
            answer(stream, polled)
            look()
            verify(/timeout=4"/.test(asked()))
            answer(stream, news)
            verify(stream.running, "one after another")
            p.hold("test", false)
            verify(stream.stopped)
            stream.end(15, 1)
            answer(stream, polled)
            for (const curl of p.data) if (curl.interval === Logic.stCalmGapMs) curl.triggered()
            const text = asked()
            verify(/timeout=55"/.test(text) && Number(/max-time = ([\d.]+)/.exec(text)[1]) > 55, text)
            // nothing happened: the next at once.
            stream.stdout.text = polled
            stream.end(0, 0)
            verify(stream.running)
            p.hold("card:test", false)
            verify(stream.stopped)
        }
        function watchWait(provider) {
            return Array.from(provider.data).find(o => o instanceof Verticals.WatchWait)
        }
        function test_calm_retries_fire_once_together() {
            make(syncthingType)
            config.content = ""
            const st = p
            make(tailscaleType)
            const ts = p
            const elapsed = []
            for (const provider of [st, ts]) {
                const w = watchWait(provider)
                const start = Date.now()
                w.triggered.connect(() => elapsed.push(Date.now() - start))
                provider.hold("card:test", true)
                if (provider === ts) stream.end(7, 0)
                compare(provider.machine.wait, "retry")
                verify(w.pending && w.pending.armed)
                compare(w.delay, 15000)
            }
            tryVerify(() => elapsed.length === 2, 20000)
            verify(elapsed.every(ms => ms >= 15000), JSON.stringify(elapsed))
            compare([st.machine.streams, ts.machine.streams], [2, 2])
            stream.end(7, 0)
            for (const provider of [st, ts]) {
                const w = watchWait(provider)
                compare(w.delay, 30000)
                verify(w.pending && w.pending.armed)
                provider.hold("card:test", false)
                compare(w.pending, null)
            }
        }
        function test_calm_retry_replaced_by_card_and_cancelled_on_close() {
            for (const type of [syncthingType, tailscaleType]) {
                make(type)
                if (type === syncthingType) config.content = ""
                const w = watchWait(p)
                let fired = 0
                w.triggered.connect(() => fired++)
                p.hold("card:test", true)
                if (type === tailscaleType) stream.end(7, 0)
                const old = w.pending, ticket = w.generation
                p.hold("detail", true)
                verify(!old.armed && w.pending !== old)
                if (type === tailscaleType) {
                    verify(stream.running && w.pending.armed)
                    compare(w.delay, Logic.tsSilenceMs)
                    stream.end(7, 0)
                }
                const quick = w.pending
                verify(quick.armed)
                compare(w.delay, 1000)
                w.expired(ticket) // already queued when the card opened
                wait(30)
                compare(fired, 0)
                compare(w.pending, quick)
                p.hold("detail", false)
                compare(w.pending, quick, "let the quick retry finish")
                p.hold("card:test", false)
                verify(!quick.armed && !w.pending)
            }
        }
        function test_line_restarts_silence_then_a_quiet_stream_is_replaced_data() {
            return [{ tag: "tailscale", ms: 4500 }, { tag: "syncthing", ms: 5500 }]
        }
        function test_line_restarts_silence_then_a_quiet_stream_is_replaced(data) {
            const st = data.tag === "syncthing"
            make(st ? syncthingType : tailscaleType)
            const read = () => {
                verify(reader.running)
                if (st) look()
                else answer(reader, '{"BackendState":"Running","Peer":null}' + Logic.tsMark + '{"ExitNodeID":"","ExitNodeIP":""}' + Logic.tsMark)
                compare(p.readback.phase, st ? "synced" : "on")
                verify(!reader.running)
            }
            const fires = []
            watchWait(p).triggered.connect(() => fires.push(Date.now()))
            p.hold("detail", true)
            read()
            if (st) { answer(stream, polled); read() } // the first poll always brings news
            const asks = p.machine.asks
            wait(1000)
            const line = Date.now()
            if (st) answer(stream, polled)
            else stream.stdout.read('{"Engine":{}}')
            compare(p.machine.asks, asks)
            tryVerify(() => reader.running, data.ms + 2000)
            compare(fires.length, 1)
            verify(fires[0] >= line + data.ms, "the deadline before the heartbeat fired")
            compare([p.machine.wait, p.machine.asks], ["", asks + 1])
            read()
            compare([p.machine.wait, stream.stopped], ["retry", true])
            stream.end(15, 1)
            tryVerify(() => stream.running && reader.running, 3000)
            compare([fires.length, p.machine.streams, p.machine.wait], [2, 2, "silence"])
            read()
            p.hold("detail", false)
        }
        function test_silence_replaced_by_eager_retry() {
            make(syncthingType)
            const w = watchWait(p)
            p.hold("detail", true)
            const silence = w.pending
            verify(silence.armed)
            compare(w.delay, Logic.stSilenceMs)
            const start = Date.now()
            config.content = ""
            stream.end(7, 0)
            verify(!silence.armed && w.pending.armed)
            compare(w.delay, 1000)
            tryVerify(() => p.machine.streams === 2, 3000)
            verify(Date.now() - start >= 1000)
            compare(w.delay, 2000)
            p.hold("detail", false)
            compare(w.pending, null)
        }
        Component { id: reloadable; Loader { sourceComponent: syncthingType } }
        function test_calm_retry_early_wake_stop_and_parent_reload() {
            const loader = createTemporaryObject(reloadable, scene)
            const provider = loader.item // no config
            const w = watchWait(provider)
            let fired = 0
            w.triggered.connect(() => fired++)
            provider.hold("card:test", true)
            const early = w.pending
            early.destroy()
            tryVerify(() => w.pending && w.pending !== early)
            compare(fired, 0)
            const cancelled = w.pending
            provider.hold("card:test", false)
            verify(!cancelled.armed)
            provider.hold("card:test", true)
            const replacement = w.pending
            wait(30)
            compare(w.pending, replacement)
            compare(fired, 0)
            w.clock.start -= w.delay // due now, but destruction isn't a timeout
            loader.active = false
            loader.active = true
            wait(30)
            compare(fired, 0)
            compare(loader.item.machine.streams, 0)
        }
        function test_tile_retry_advances_checked_without_republishing_the_same_failure() {
            for (const id of ["syncthing", "tailscale"]) {
                make(id === "syncthing" ? syncthingType : tailscaleType)
                if (id === "syncthing") config.content = ""
                const fail = () => {
                    if (id === "syncthing") return // no config: fails before curl
                    stream.end(7, 0)
                    reader.end(7, 0)
                    if (reader.running) reader.end(7, 0)
                }
                p.hold("card:test", true)
                fail()
                compare(p.machine.wait, "retry")
                const adopted = Logic.adoptIn(id, p.readback, 1)
                const checked = p.machine.at
                let changes = 0
                p.readbackChanged.connect(() => { changes++ })
                wait(5)
                p.step({ kind: "timer" })
                fail()
                compare(changes, 0, "unchanged retry must not invalidate the whole registry")
                verify(p.machine.at > checked)
                compare(Logic.readOut(Logic.emptyBook, id, adopted).state.checked, new Date(p.machine.at).toISOString())
                p.hold("card:test", false)
                verify(changes > 0, "a real change still publishes")
            }
        }
        function test_tailscales_stream_is_quiet_for_a_tile() {
            make(tailscaleType)
            const mask = () => Number(/mask=(\d+)/.exec(JSON.stringify(stream.command))[1])
            p.hold("card:test", true)
            compare(mask() & 3, 2)
            p.hold("test", true)
            stream.end(15, 1)
            compare(mask() & 3, 3)
        }

        // S15
        function test_a_pause_whose_answer_was_lost() {
            make(syncthingType)
            const failures = []
            p.failed.connect((request, reason) => failures.push(request + " " + reason))
            p.hold("test", true)
            look()
            p.dispatch("a", "setPaused", true)
            look()
            writer.started()
            writer.end(52, 0)
            compare([failures.length, p.readback.done], [0, ""])
            const paused = folders.replace('"paused":false,"connected"', '"paused":true,"connected"')
            look(paused)
            compare([failures.length, p.readback.done], [0, "a"])
            p.settled("a")
            // nobody was there to pause: said at once.
            p.dispatch("b", "setPaused", false)
            look()
            compare(writer.running, false, "resumed by somebody else already")
            p.settled("b")
            p.dispatch("c", "setPaused", true)
            look()
            verify(writer.running)
            writer.started()
            writer.end(7, 0)
            compare(failures, ["c driver"])
        }

        // S18
        function test_let_go_during_the_first_get() {
            for (const type of [syncthingType, tailscaleType]) {
                make(type)
                p.hold("test", true)
                reader.started()
                p.hold("test", false)
                verify(reader.stopped)
                // its answer was already here.
                reader.stdout.text = folders
                reader.end(0, 0)
                compare([reader.starts, reader.running, p.readback.at], [1, false, 0])
                // ended before it began: it asks nothing.
                p.hold("test", true)
                p.hold("test", false)
                reader.lines = []
                reader.started()
                if (type === syncthingType) compare(told(reader), "")
                // opened again before it's gone: the next one waits for that.
                p.hold("test", true)
                compare(reader.starts, 2)
                reader.end(15, 1)
                compare([reader.starts, reader.running], [3, true])
                p.hold("test", false)
                reader.end(15, 1)
                stream.end(15, 1)
            }
        }
        function test_controls_read_completes() {
            make(syncthingType)
            p.hold("test", true)
            p.refresh()
            p.hold("test", false)
            verify(!reader.stopped)
            look()
            compare([p.readback.phase, p.readback.live, reader.running], ["synced", false, false])
            p.refresh()
            look()
            // the second one knew the folder.
            compare(reader.starts, 3)
        }

        // S13, S18: whatever happens in whatever order, a curl is told what the
        // last look at the settings found, and nothing once it's obsolete.
        function test_any_order() {
            for (let seed = 1; seed <= 150; seed++) {
                let r = seed * 7919
                const random = n => { r = (r * 48271) % 2147483647; return r % n }
                make(syncthingType)
                let held = false
                let tiled = false
                let asked = 0
                const curls = [stream, reader, writer]
                const begun = [0, 0, 0]
                let port = 1
                // the file as it was when a curl last started: it's looked at right before.
                let latest = "1 made-up-key"
                const starts = () => stream.starts + reader.starts + writer.starts
                for (let i = 0; i < 60; i++) {
                    const was = starts()
                    const now = config.content === "" ? "" : /enabled="false"/.test(config.content) ? "" : `${port} key-${port}`.replace(/^1 key-1$/, "1 made-up-key")
                    const k = random(8)
                    if (k === 0) p.hold("test", held = !held)
                    // R3: and tiles come and go.
                    else if (k === 4 && random(2)) p.hold("card:test", tiled = !tiled)
                    else if (k === 1) {
                        port++
                        config.content = random(4) === 0 ? "" : gui(port, "key-" + port, random(4) > 0)
                        continue
                    } else if (k === 2) p.dispatch("r" + ++asked, random(3) ? "setPaused" : "rescan", random(2) === 0)
                    else if (k === 3) p.settled("r" + asked)
                    else if (k === 4) p.refresh()
                    else {
                        const n = random(3)
                        const curl = curls[n]
                        if (!curl.running) continue
                        if (begun[n] !== curl.starts) {
                            begun[n] = curl.starts
                            const over = curl.stopped
                            curl.started()
                            const said = told(curl)
                            verify(over ? said === "" : said === "" || said === latest, `seed ${seed}: told ${said}, the last look found ${latest}`)
                            verify(over || said !== "" || p.to === null, `seed ${seed}: told nothing`)
                        } else if (random(4) === 0) curl.end([7, 28, 52][random(3)], 0)
                        else {
                            curl.stdout.text = curl === stream ? polled : curl === writer ? "\n=== 200\n" : reader.paths.length === 2 ? folders : folder
                            curl.end(curl.stopped ? 15 : 0, curl.stopped ? 1 : 0)
                        }
                    }
                    if (p.to !== null) latest = `${/:(\d+)\//.exec(p.to.base)[1]} ${p.to.key}`
                    if (starts() !== was) compare(latest, now, `seed ${seed}: a curl started on settings that are over`)
                }
                if (held) p.hold("test", false)
                if (tiled) p.hold("card:test", false)
                p.settled("r" + asked)
                for (let i = 0; i < 20; i++) for (const curl of curls) if (curl.running) {
                    verify(curl.stopped || curl === reader, `seed ${seed}: still wanted`)
                    curl.end(15, 1)
                }
                verify(curls.every(c => !c.running), `seed ${seed}: something still runs`)
                p.destroy()
            }
        }

        function test_a_pause_that_hangs_ends_with_its_request() {
            make(syncthingType)
            p.hold("test", true)
            p.dispatch("a", "setPaused", true)
            look() // the hold's own
            look()
            verify(writer.running)
            writer.lines = []
            writer.started()
            const text = writer.lines.join("")
            verify(text.indexOf("system/pause") > 0 && text.indexOf("made-up-key") > 0)
            compare(/max-time = (\d+)/.exec(text)[1], "8")
            compare(JSON.stringify(writer.command), '["curl","-q","-K","-"]')
            p.hold("test", false)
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
            compare(/max-time = (\d+)/.exec(writer.lines.join(""))[1], "0", "only its request ends it")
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
            answer(reader, '{"BackendState":"Running","Peer":{"k":{"ID":"nFakeLamp","DNSName":"lamp.x.","Online":true,"ExitNodeOption":true}}}' + Logic.tsMark + '{"ExitNodeID":"auto:any","ExitNodeIP":"","AutoExitNode":"any"}' + Logic.tsMark)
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
            p.hold("test", true)
            stream.stdout.read('{"State":6}')
            verify(!stream.stopped)
            stream.stdout.read("nonsense")
            verify(stream.stopped)
        }
    }
}
