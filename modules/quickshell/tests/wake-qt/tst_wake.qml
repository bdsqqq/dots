import QtQuick
import QtTest
import Quickshell
import "overlays" as Overlays

TestCase {
    id: tc
    name: "wake"

    Component { id: made; Overlays.WakeGate {} }
    property var gate: null

    function init() {
        Quickshell.ran = []
        gate = createTemporaryObject(made, tc)
        verify(gate.helper.running)
    }
    function say(line) { gate.helper.stdout.read(line) }
    function critical(on) { gate.server = { trackedNotifications: { values: on ? [{ urgency: 2 }] : [{ urgency: 1 }] } } }

    function test_answers_about_critical_notifications() {
        critical(true)
        compare(gate.helper.lines, [])
        say("ready")
        compare(gate.helper.lines, ["critical 1"])
        critical(false)
        say("state")
        compare(gate.helper.lines, ["critical 1", "critical 0", "critical 0"])
    }
    function test_dark_is_the_helpers_job() {
        say("ready")
        gate.dark()
        compare(gate.helper.lines, ["critical 0", "dark"])
        compare(Quickshell.ran, [])
    }
    function test_dark_without_a_helper_still_darkens() {
        gate.dark()
        compare(gate.helper.lines, [])
        compare(Quickshell.ran, ["niri msg action power-off-monitors"])
    }
    function test_helper_gone_while_dark_lights_the_screens() {
        say("ready")
        gate.dark()
        gate.helper.running = false
        compare(Quickshell.ran, ["niri msg action power-on-monitors"])
        verify(!gate.ready)
        tryCompare(gate.helper, "running", true, 5000)
    }
    function test_helper_gone_otherwise_leaves_them() {
        say("ready")
        gate.helper.running = false
        compare(Quickshell.ran, [])
    }
}
