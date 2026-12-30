// a burst of networks is one publish (NetworkModule.qml `refresh`), and nothing
// that settles a request, or that a view opens on, is lost or late for it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Networking
import Made
import "controls" as Controls
import "verticals" as Verticals
import "verticals/Logic.js" as Logic
import "primitives/FrameLogic.js" as Events

TestCase {
    id: test
    name: "wifi"
    when: windowShown

    Component {
        id: networkType
        QtObject {
            property string name
            property real signalStrength: 0.5
            property int security: 10 // Open
            property bool known: false
            property bool connected: false
            property int state: 0
            property var nmSettings: []
            property int joins: 0
            signal connectionFailed(int reason)
            function connect(): void { joins++ }
        }
    }
    // quickshell 0.3.2, nm/wireless.cpp registerNetwork: what isn't saved or
    // joined shows only while scanning, and the switch turns them one by one,
    // each its own change, inside the write.
    Component {
        id: deviceType
        QtObject {
            property int type: DeviceType.Wifi
            property string name: "wlan0"
            property bool connected: false
            property bool scannerEnabled: false
            property var all: []
            property var networks: ({ values: [] })
            onScannerEnabledChanged: { for (const n of all) if (!n.known && !n.connected) shown(n, scannerEnabled) }
            function shown(n: var, on: bool): void {
                const rest = networks.values.filter(x => x !== n)
                networks = { values: on ? rest.concat([n]) : rest }
            }
            function add(n: var): void {
                all = all.concat([n])
                if (scannerEnabled || n.known || n.connected) shown(n, true)
            }
            function drop(n: var): void {
                all = all.filter(x => x !== n)
                shown(n, false)
            }
        }
    }
    Component { id: moduleType; NetworkModule {} }
    Component { id: registryType; Verticals.Registry {} }
    Component { id: cardType; Controls.DetailCard { width: 360; vertical: "wifi" } }
    Component {
        id: windowType
        Window {
            property int frames: 0
            width: 360; height: 800; visible: true
            onFrameSwapped: frames++
        }
    }

    property var device
    property var module
    property var registry
    property var win
    property int publishes: 0
    property var started: []
    Connections {
        target: test.registry?.avail ?? null
        function onWifiChanged() { test.publishes++ }
    }

    function net(name, more) { return networkType.createObject(test, Object.assign({ name: name }, more)) }
    function known(name, more) { return net(name, Object.assign({ known: true, nmSettings: [{ uuid: "uuid-" + name }] }, more)) }
    function begin(n) {
        device = deviceType.createObject(test)
        device.add(known("home", { signalStrength: 0.9, connected: true }))
        device.add(known("work", { signalStrength: 0.8 }))
        for (let i = 2; i < n; i++) device.add(net("net " + i, { signalStrength: 0.7 - i / 100 }))
        Networking.wifiEnabled = true
        Networking.devices = { values: [device] }
        module = moduleType.createObject(test)
        registry = registryType.createObject(test, { supplied: { wifi: module } })
        win = windowType.createObject(null)
        waitForRendering(win.contentItem)
        still()
        reset()
    }
    function init() {
        failOnWarning(/Binding loop|TypeError|ReferenceError/)
        started = []
        Quickshell.run = p => started.push(p)
    }
    function cleanup() {
        Quickshell.run = null
        // a join still waiting ends first: the module clears up after it a turn later.
        Networking.devices = { values: [] }
        wait(20)
        for (const o of [win, registry, module, device]) if (o) o.destroy()
        win = registry = module = device = null
        wait(20)
    }
    function reset() { publishes = 0; Made.rows = 0; Made.symbols.built = 0 }
    function still() { wait(60) }
    function open() { return cardType.createObject(win.contentItem, { registry: registry }) }
    function state() { return registry.stateOf("wifi") }
    function names() { return state().networks.map(n => n.name) }
    function idOf(name) { return state().networks.find(n => n.name === name).id }
    function phase(r) { return JSON.parse(registry.status(r.accepted)) }
    // what is published is what is there.
    function current() { compare(names().sort(), device.networks.values.map(n => n.name).sort()) }
    function say(line) { const p = started[started.length - 1]; p.stdout.read(p.command[4] + " " + line) }
    // ms until `n` networks are published and drawn.
    function timed(act, n) {
        const at = Date.now()
        act()
        while (names().length !== n && Date.now() - at < 5000) wait(1)
        const frames = win.frames
        win.contentItem.update()
        win.requestUpdate()
        while (win.frames === frames && Date.now() - at < 5000) wait(1)
        return Date.now() - at
    }
    function median(list) { return list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)] }

    function test_a_burst_is_one_publish_data() { return [10, 20, 30, 50].map(n => ({ tag: String(n), n: n })) }
    function test_a_burst_is_one_publish(d) {
        begin(d.n)
        const ms = { open: [], close: [] }, made = {}
        for (let i = 0; i < 5; i++) {
            let card
            reset()
            ms.open.push(timed(() => card = open(), d.n))
            still()
            current()
            made.open = [publishes, Made.rows]
            reset()
            ms.close.push(timed(() => card.live = false, 2))
            still()
            current()
            made.close = [publishes, Made.rows]
            card.destroy()
            wait(0)
        }
        console.info(d.n + " networks:", ["open", "close"].map(k => k + " " + median(ms[k]) + "ms, " + made[k][0] + " publishes, " + made[k][1] + " rows").join("; "))
        compare(made.open[0], 1)
        compare(made.close[0], 1)
        // the two saved ones, then all of them; each beside the card's own few.
        verify(made.open[1] <= d.n + 2 + 6, "rows: " + made.open[1])
        verify(made.close[1] <= 2 + 2, "rows: " + made.close[1])
    }
    // each network its own message: a turn of the event loop apart. nothing is
    // drawn, so the turns are short and Qt.callLater would publish all 30.
    function test_spaced_messages() {
        begin(2)
        registry.hold("wifi", "detail", true)
        still()
        reset()
        const at = Date.now()
        for (let i = 0; i < 30; i++) { device.add(net("late " + i)); wait(1) }
        const took = Date.now() - at
        still()
        console.info("30 messages in " + took + "ms:", publishes, "publishes")
        verify(publishes <= Math.ceil(took / 16) + 1, publishes + " in " + took + "ms")
        verify(publishes < 30)
        compare(names().length, 32)
        current()
        // the very last change of a burst, and one right after a publish.
        const last = device.all[31]
        device.drop(last)
        last.signalStrength = 0.1
        device.add(last)
        last.signalStrength = 0.65
        still()
        compare(state().networks.find(n => n.name === "late 29").signal, 65)
        module.refresh()
        device.drop(last)
        tryVerify(() => names().length === 31, 100)
        current()
        reset()
        wait(100)
        compare([publishes, module.due, module.burst.pending], [0, false, null], "at rest")
    }
    function test_a_card_opens_on_the_list() {
        begin(20)
        const card = open()
        compare(names().length, 20, "before its first frame")
        const seen = card.model.sections.find(s => s.rows.length >= 20)
        verify(seen, "and drawn from it")
        compare(card.model.status, "ready")
    }
    // built for the size it is drawn at, not first for none.
    function test_a_rows_symbol_is_built_once() {
        begin(20)
        reset()
        open()
        still()
        verify(Made.rows >= 10)
        // one per row, and the back chevron.
        verify(Made.symbols.built > 10 && Made.symbols.built <= Made.rows + 1, Made.symbols.built + " symbols built for " + Made.rows + " rows")
    }
    function test_no_adapter_does_not_wait() {
        begin(10)
        open()
        still()
        reset()
        Networking.devices = { values: [] }
        wait(0)
        compare(registry.avail.wifi, { status: "unavailable", reason: "no wi-fi device" })
        Networking.devices = { values: [device] }
        wait(0)
        compare(registry.avail.wifi.status, "ready")
        still()
        current()
    }
    function test_a_radio_off_and_on_with_the_card_open() {
        begin(20)
        const card = open()
        still()
        Networking.wifiEnabled = false
        wait(0)
        compare([state().enabled, state().networks.length, device.scannerEnabled], [false, 0, false])
        still()
        reset()
        Networking.wifiEnabled = true
        tryVerify(() => state().enabled && names().length === 20, 200)
        verify(device.scannerEnabled, "held again")
        verify(card.radioOn)
        verify(card.model.sections.some(s => s.rows.length >= 20), "drawn")
        still()
        verify(publishes <= 3, publishes + " publishes")
        current()
    }
    // what can settle, fail or cancel a request is out at once and in order,
    // also when it is over within one turn of the event loop.
    function test_a_radio_flap_keeps_discovery_and_ends_a_join() {
        begin(20)
        const cards = ["one", "two"].map(k => cardType.createObject(win.contentItem, { registry: registry, holdKey: k }))
        still()
        const r = registry.invoke("wifi", "connect", idOf("work"))
        reset()
        Networking.wifiEnabled = false
        compare([phase(r).phase, phase(r).reason, state().enabled], ["failed", "disappeared", false])
        Networking.wifiEnabled = true
        still()
        compare(Object.keys(module.holds).sort(), ["one", "two"])
        compare([device.scannerEnabled, names().length], [true, 20])
        verify(cards.every(c => c.radioOn))
        verify(publishes <= 4, publishes + " publishes")
        current()
    }
    function test_a_scan_that_landed_outlives_the_radio() {
        begin(5)
        let r = registry.invoke("wifi", "rescan", null)
        say("before 100")
        say("latest 200")
        Networking.wifiEnabled = false
        compare(phase(r).phase, "applied")
        Networking.wifiEnabled = true
        // one that had not.
        r = registry.invoke("wifi", "rescan", null)
        say("before 200")
        Networking.wifiEnabled = false
        compare([phase(r).phase, phase(r).reason], ["failed", "disappeared"])
        still()
        compare(Object.keys(module.scans), [])
        Networking.wifiEnabled = true
        still()
        compare([state().enabled, Object.keys(state().scans).length], [true, 0])
    }
    function test_a_radio_read_beats_the_deadline() {
        begin(5)
        const r = registry.invoke("wifi", "setEnabled", false)
        say("read false")
        registry.commit(Logic.expire(registry.book, Date.now() + 60000))
        compare(phase(r).phase, "applied")
    }
    function test_a_replaced_network_ends_its_join() {
        begin(5)
        open()
        still()
        const old = device.all.find(n => n.name === "net 3")
        const r = registry.invoke("wifi", "connect", idOf("net 3"))
        device.drop(old)
        old.destroy()
        const again = net("net 3")
        device.add(again)
        compare([phase(r).phase, phase(r).reason], ["failed", "disappeared"])
        still()
        verify(registry.invoke("wifi", "connect", idOf("net 3")).accepted, "a retry")
        compare(again.joins, 1)
    }
    // the row still drawn is not what is there now.
    function test_a_stale_row_joins_nothing() {
        begin(5)
        open()
        still()
        const cafe = device.all.find(n => n.name === "net 3"), id = idOf("net 3")
        device.drop(cafe)
        const evil = net("net 3", { security: 3 })
        device.add(evil)
        compare(idOf("net 3"), id, "not published yet")
        compare(registry.invoke("wifi", "connect", id), { error: "stale" })
        const other = idOf("net 4")
        device.drop(device.all.find(n => n.name === "net 4"))
        compare(registry.invoke("wifi", "connect", other), { error: "stale" })
        compare(device.all.concat([cafe]).map(n => n.joins).filter(n => n > 0), [])
        // one still there is joined, whatever moved around it.
        const work = device.all.find(n => n.name === "work"), workId = idOf("work")
        device.add(net("new", { signalStrength: 0.85 }))
        verify(registry.invoke("wifi", "connect", workId).accepted)
        compare(work.joins, 1)
    }
    // pressed on a real row, with a change unpublished: the list is remade under the press.
    function test_a_tapped_row_joins_its_own() {
        begin(5)
        const card = open()
        waitForRendering(win.contentItem)
        still()
        const row = name => {
            const look = i => { if (i.label === name && "pressTarget" in i) return i; for (const c of i.children) { const f = look(c); if (f) return f } return null }
            return look(card)
        }
        // the one above goes, so every row moves up.
        device.drop(device.all.find(n => n.name === "net 2"))
        mouseClick(row("net 3"))
        compare(device.all.filter(n => n.joins > 0).map(n => n.name), ["net 3"])
        current()
        verify(card.submitted !== "")
        still()
        // gone itself: nothing joins, and the card says so.
        device.all.forEach(n => n.joins = 0)
        registry.commit(registry.book)
        const pending = registry.pendingFor("wifi").id
        module.failed(pending, "driver")
        device.drop(device.all.find(n => n.name === "net 4"))
        mouseClick(row("net 4"))
        compare(device.all.filter(n => n.joins > 0).length, 0)
        compare(card.note.reason, "stale")
    }
    function test_a_join_settles() {
        begin(5)
        open()
        still()
        const home = device.all[0], work = device.all[1]
        let r = registry.invoke("wifi", "connect", idOf("work"))
        work.state = ConnectionState.Connecting
        still()
        compare([phase(r).phase, state().connecting], ["pending", idOf("work")])
        home.connected = false
        work.state = ConnectionState.Connected
        work.connected = true
        compare(phase(r).phase, "applied")
        // refused, in the same turn as what it changed.
        r = registry.invoke("wifi", "connect", idOf("home"))
        home.state = ConnectionState.Connecting
        still()
        home.state = ConnectionState.Disconnected
        home.connectionFailed(ConnectionFailReason.NoSecrets)
        compare([phase(r).phase, phase(r).reason, state().connecting], ["failed", "credentials", null])
        // joined, then dropped before anything was published.
        r = registry.invoke("wifi", "connect", idOf("home"))
        work.connected = false
        home.connected = true
        home.connected = false
        home.connectionFailed(ConnectionFailReason.Unknown)
        compare(phase(r).phase, "applied")
        still()
        compare(state().current, null)
    }
    function test_the_radio_settles() {
        begin(5)
        open()
        still()
        let r = registry.invoke("wifi", "setEnabled", false)
        say("read true")
        still()
        compare(phase(r).phase, "pending")
        Networking.wifiEnabled = false
        say("read false")
        started[0].exited(0, 0)
        tryVerify(() => phase(r).phase === "applied", 100)
        still()
        compare([state().enabled, Object.keys(state().radio).length], [false, 0])
        r = registry.invoke("wifi", "setEnabled", true)
        say("final false")
        tryVerify(() => phase(r).phase === "failed", 100)
        compare(phase(r).reason, "denied")
        // the driver's error comes before what it had already changed is out.
        r = registry.invoke("wifi", "setEnabled", true)
        say("read true")
        started[2].exited(1, 0)
        compare(phase(r).phase, "applied")
    }
    // [action, outcome, reason] of each request's event since the last call.
    function told() {
        return Events.takeEventLines(Events.noIdentity).map(l => JSON.parse(l)).filter(e => e.operation === "control.change")
            .map(e => [e.context.action, e.outcome, e.context.reasonCode ?? ""])
    }
    function test_the_switch_ends_a_scan_or_a_join() {
        begin(5)
        open()
        still()
        told()
        const scan = registry.invoke("wifi", "rescan", null)
        const run = started[0]
        say("before 100")
        compare(Object.keys(module.scans), [scan.accepted])
        let off = registry.invoke("wifi", "setEnabled", false)
        verify(off.accepted)
        verify(!run.running, "the scan's process is stopped")
        run.exited(0, 1)
        still()
        compare([Object.keys(module.scans).length, Object.keys(module.runs)], [0, [off.accepted]])
        compare(phase(scan).reason, "replaced")
        say("read false")
        tryVerify(() => phase(off).phase === "applied", 100)
        compare(told(), [["rescan", "skipped", "replaced"], ["setEnabled", "succeeded", ""]])
        const join = registry.invoke("wifi", "connect", idOf("work"))
        verify(join.accepted && module.watched !== null)
        off = registry.invoke("wifi", "setEnabled", false)
        verify(module.watched === null)
        say("final true")
        tryVerify(() => phase(off).phase === "failed", 100)
        compare(told(), [["connect", "skipped", "replaced"], ["setEnabled", "failed", "denied"]])
    }
    // a mute behind a volume (vertical.ts `during`): the real Registry.qml sends it.
    Component {
        id: speakerType
        QtObject {
            property var sent: []
            property var released: []
            property var readback: heard({})
            signal failed(string request, string reason)
            function heard(confirmed) { return { backend: true, sinks: [{ node: 4, name: "s", gen: 1, label: "s" }], current: 4, configured: 4, heard: { node: 4, muted: false, volume: 0.5 }, confirmed: confirmed } }
            function dispatch(request, op, target) { sent = sent.concat([request + " " + op]) }
            function settled(request) { released = released.concat([request]) }
        }
    }
    function test_a_waiting_request_is_sent_and_told_of_once() {
        begin(2)
        const speaker = speakerType.createObject(test)
        const all = registryType.createObject(test, { supplied: { wifi: module, sound: speaker } })
        told()
        all.invoke("sound", "setVolume", { percent: 30 })
        all.invoke("sound", "setMuted", true)
        all.invoke("sound", "setMuted", true)
        compare(speaker.sent, ["sound-1 setVolume"])
        speaker.readback = speaker.heard({ "sound-1": { node: 4, muted: false, volume: 0.3, final: false } })
        compare(speaker.sent, ["sound-1 setVolume", "sound-3 setMuted"])
        speaker.failed("sound-3", "driver")
        compare(speaker.released, ["sound-2", "sound-1", "sound-3"])
        compare(told(), [["setMuted", "skipped", "replaced"], ["setVolume", "succeeded", ""], ["setMuted", "failed", "driver"]])
        // it goes when the one before fails, too, and nothing is left behind.
        all.invoke("sound", "setVolume", { percent: 40 })
        all.invoke("sound", "setMuted", true)
        speaker.failed("sound-4", "driver")
        compare(speaker.sent.length, 4)
        speaker.failed("sound-5", "driver")
        compare(told().length, 2)
        compare(Object.keys(all.asking).length, 0)
        all.destroy()
        speaker.destroy()
    }
    function test_a_rescan_settles_and_its_hold_ends() {
        begin(20)
        compare(names().length, 2)
        // no view: ipc's.
        const r = registry.invoke("wifi", "rescan", null)
        say("before 100")
        still()
        compare([phase(r).phase, names().length], ["pending", 20])
        say("latest 200")
        tryVerify(() => phase(r).phase === "applied", 100)
        still()
        compare(Object.keys(module.holds), ["rescan"], "past the scan")
        verify(device.scannerEnabled)
        // its time is up.
        reset()
        module.holds = { rescan: Date.now() + 100 }
        tryVerify(() => !device.scannerEnabled, 1500)
        tryVerify(() => names().length === 2, 100)
        still()
        compare(publishes, 1)
        compare(module.holding, false)
    }
}
