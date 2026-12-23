import QtQuick
import QtTest
import Quickshell.Io
import "verticals" as P
import "verticals/Logic.js" as Logic
import "controls" as Controls

Item {
    width: 400
    height: 800
    Controls.Sections { id: sections; width: 400 }

    TestCase {
        id: root
        name: "sensors"
        when: windowShown

        // BrightnessModule.qml's side: the last level its watch read.
        component Module: QtObject {
            property bool probed: true
            property bool hasBacklight: true
            property int maxBrightness: 1000
            property string sysfsDir: "/sys/class/backlight/test/"
            property int readPercent: 50
            function adopt(raw) { readPercent = Math.round(raw / 10) }
        }
        component Shell: QtObject {
            property var sensors: QtObject {
                property var state: Logic.sensorsInit
                property var wants: ({ accel: false, light: false })
                function want(k, on) { wants[k] = on }
                function look() {}
                function say(k, more) {
                    const s = Object.assign({}, state, more)
                    s.status = Object.assign({}, state.status)
                    s.status[k] = "live"
                    state = s
                }
            }
            property var providers: ({ displays: displays })
            property var displays: QtObject {
                property var turns: []
                signal autoNews(string news)
                function autoTurn(on, to) { turns = turns.concat([to]) }
            }
            property var niriState: ({ focusedOutput: "eDP-1", ready: true, activeApp: "ghostty", fullscreenOn: () => false })
            property var avail: ({ record: record("off"), displays: Logic.adoptIn("displays", { backend: true, outputs: panel }, 1) })
            readonly property var panel: ({ "eDP-1": { name: "eDP-1", modes: [], logical: { x: 0, y: 0, width: 800, height: 500, scale: 1, transform: "Normal" } } })
            property bool savedReady: true
            property var file: ({ rotate: { on: true }, display: { auto: true } })
            function record(phase) { return { status: "ready", generation: 1, state: { phase: phase } } }
            function saved(id) { return file[id] }
            function save(id, patch) { file[id] = Object.assign({}, file[id], patch) }
        }
        Component { id: moduleOf; Module {} }
        Component { id: shellOf; Shell {} }
        Component { id: displayOf; P.DisplayProvider {} }
        Component { id: rotateOf; P.RotateProvider {} }

        property var book: Logic.emptyBook
        property int generation: 1
        property var p: null
        Connections {
            target: root.p
            function onReadbackChanged() { root.book = Logic.observeIn(root.book, "display", root.avail()) }
            function onFailed(request, reason) { root.book = Logic.failRequest(root.book, request, reason) }
        }
        function avail() { return Logic.adoptIn("display", p.readback, ++generation) }
        function set(percent) {
            const b = Logic.invokeIn(book, "display", "setBrightness", percent, avail(), 0)
            book = b.book
            p.dispatch(b.dispatch.request, "setBrightness", b.dispatch.target)
            return b.dispatch.request
        }
        function phase(id) { return Logic.statusIn(book, id).phase }

        function lit(level) {
            const shell = createTemporaryObject(shellOf, root)
            const module = createTemporaryObject(moduleOf, root, { readPercent: level })
            p = createTemporaryObject(displayOf, root, { source: module, registry: shell })
            wait(20)
            shell.sensors.say("light", { lux: 200 })
            wait(20)
            return module
        }
        function init() { Procs.live = []; book = Logic.emptyBook }

        // S3: 46 is what 200 lux asks for, so nothing else writes.
        function test_a_level_is_applied_by_the_read_after_its_write() {
            const module = lit(46)
            compare(p.auto.on, true)
            compare(Procs.live.length, 0)
            const r = set(47)
            wait(20)
            compare(phase(r), "pending")
            // the watch says something meanwhile.
            module.readPercent = 47
            wait(20)
            compare(phase(r), "pending")
            compare(Procs.live[0].command.slice(4), ["47%", "/sys/class/backlight/test/brightness"])
            Procs.live[0].end("470\n", 0)
            tryVerify(() => phase(r) === "applied")
            compare(p.registry.file.display.offset, 1)
        }
        function test_a_write_that_fails_is_never_applied() {
            lit(46)
            const r = set(47)
            wait(20)
            Procs.live[0].end("", 1)
            tryVerify(() => phase(r) !== "pending")
            compare(phase(r), "failed")
            compare(p.registry.file.display.offset, undefined)
            compare(p.auto.on, true)
        }
        function test_a_level_it_already_has_is_applied_too() {
            lit(46)
            const r = set(46)
            wait(20)
            compare(phase(r), "pending")
            Procs.live[0].end("460\n", 0)
            tryVerify(() => phase(r) === "applied")
        }

        function test_a_recording_holds_the_turn() {
            const shell = createTemporaryObject(shellOf, root)
            const rotate = createTemporaryObject(rotateOf, root, { registry: shell })
            wait(20)
            shell.sensors.say("accel", { orientation: "normal", tilt: "vertical" })
            tryVerify(() => shell.displays.turns.indexOf("normal") >= 0)
            const records = phase => { shell.avail = Object.assign({}, shell.avail, { record: shell.record(phase) }) }
            records("starting")
            tryVerify(() => rotate.readback.paused === "Paused: recording")
            records("on")
            shell.sensors.say("accel", { orientation: "left-up" })
            wait(1000)
            compare(shell.displays.turns.indexOf("90"), -1)
            // over while it lies flat: not yet.
            shell.sensors.say("accel", { tilt: "face-up" })
            records("off")
            wait(1000)
            compare(shell.displays.turns.indexOf("90"), -1)
            shell.sensors.say("accel", { tilt: "vertical" })
            tryVerify(() => shell.displays.turns.indexOf("90") >= 0)
        }

        // S2.
        SignalSpy { id: tapped; target: sections; signalName: "activated" }
        function test_a_checked_segment_answers_only_while_auto_is_on() {
            const outputs = { "eDP-1": { name: "eDP-1", modes: [], logical: { x: 0, y: 0, width: 800, height: 500, scale: 1, transform: "Normal" } } }
            for (const [auto, taps] of [["on", 1], ["", 0], ["picked", 0]]) {
                const a = Logic.adoptIn("displays", { backend: true, outputs: outputs, auto: auto }, 1)
                sections.model = Logic.detailOf(Logic.emptyBook, "displays", a, null, "", "eDP-1")
                wait(50)
                for (const [label, want] of [["Orientation 0°", taps], ["Orientation 90°", 1], ["Scale 1×", 0], ["Scale 2×", 1]]) {
                    tapped.clear()
                    const option = find(sections, label)
                    verify(option, label)
                    mouseClick(option)
                    compare(tapped.count, want, label + ", auto " + auto)
                }
            }
        }
        function find(item, name) {
            if (item.Accessible && item.Accessible.name === name) return item
            for (const c of item.children) { const f = find(c, name); if (f) return f }
            return null
        }
    }
}
