// the power button's light: the real NiriState.qml, BatteryProvider.qml and
// PowerLight.qml against niri events and a `go-power-led` the test plays.
//   QMLTESTSUITE=$PWD/tst_light.qml node --experimental-strip-types ../awake-qt/run.ts
import QtQuick
import QtTest
import "verticals" as Verticals
import "." as Shell

Item {
    id: scene
    Component { id: niriType; Shell.NiriState {} }
    Component {
        id: registryType
        QtObject {
            property var niriState: null
            property bool savedReady: false
            property var kept: ({})
            function saved(id) { return kept[id] ?? {} }
            function save(id, patch) { kept = Object.assign({}, kept, { [id]: patch }) }
        }
    }
    Component {
        id: providerType
        Verticals.BatteryProvider {
            property var failures: []
            source: ({ batteryPercent: 50, batteryStatus: "discharging", powerDraw: 0, currentPowerProfile: "balanced", watched: false, drawWatched: false })
            onFailed: (request, reason) => failures = failures.concat([request + " " + reason])
        }
    }
    function find(item, name) {
        for (let i = 0; item.data && i < item.data.length; i++) {
            if (item.data[i][name] !== undefined) return item.data[i]
            const found = find(item.data[i], name)
            if (found) return found
        }
        return null
    }

    TestCase {
        name: "light"
        property var niri: null
        property var registry: null
        property var p: null
        property var led: null
        function init() {
            niri = createTemporaryObject(niriType, scene)
            registry = createTemporaryObject(registryType, scene, { niriState: niri })
            p = createTemporaryObject(providerType, scene, { registry: registry })
            led = scene.find(p, "starts")
        }
        function say(on) { niri._socket.parser.read(JSON.stringify({ MonitorsPowerChanged: { on: on } })) }
        function asked() { return led.running ? led.command[led.command.length - 1] : "" }
        function answer(out, code) { led.stdout.text = out + "\n"; led.end(code ?? 0, 0); wait(5) }

        function test_follows_niri() {
            say(true)
            compare(led.starts, 0, "not before the saved choice is read")
            registry.savedReady = true
            compare(asked(), "on")
            answer("on")
            compare([p.readback.light.actual, p.readback.light.policy, led.running], ["on", "follow", false])
            say(false)
            compare(asked(), "off")
            say(true)
            compare(led.starts, 2, "one at a time")
            answer("off")
            compare(asked(), "on")
            answer("on")
            compare([p.readback.light.actual, led.starts], ["on", 3])
        }
        function test_reconnect() {
            say(true)
            registry.savedReady = true
            answer("on")
            niri._socket.connected = false
            compare([niri.monitorsOn, led.running], [null, false])
            niri._socket.connected = true
            say(false)
            compare(asked(), "off")
        }
        function test_choice_is_kept_and_failure_told() {
            say(true)
            registry.kept = { battery: { powerLight: "off" } }
            registry.savedReady = true
            compare(asked(), "off")
            answer("off")
            p.dispatch("a", "setPowerLight", "on")
            compare(registry.kept.battery.powerLight, "on")
            answer("", 1)
            compare(p.failures, ["a driver"])
            compare([p.readback.light.actual, led.running], ["", false])
        }
        function test_detail_reads_it() {
            say(true)
            registry.savedReady = true
            answer("on")
            p.hold("card:x", true)
            compare(led.starts, 1)
            p.hold("x", true)
            compare(asked(), "get")
        }
    }
}
