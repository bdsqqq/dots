import QtQuick
import QtTest
import Quickshell
import "overlays" as Overlays

TestCase {
    id: test
    name: "WakeGate"
    when: windowShown

    Component { id: make; Overlays.WakeGate {} }
    property var gate: null

    function init() {
        Quickshell.ran = []
        gate = createTemporaryObject(make, test)
        verify(gate && gate.helper && gate.win)
        say("ready")
    }
    function say(line) { gate.helper.stdout.read(line) }
    function find(name) { return findChild(gate.win.contentItem, name) }
    function asleep() {
        say("sleep")
        tryVerify(() => gate.helper.lines.indexOf("covered") >= 0, 2000)
    }

    function test_nothing_while_awake() {
        verify(gate.helper.running)
        verify(!gate.win.visible)
        verify(!gate.timer.running)
        compare(gate.frames, 0)
        compare(gate.win.wlr_layer, 3)
        compare(gate.win.wlr_namespace, "quickshell-wake")
    }
    function test_black_and_empty_before_the_suspend() {
        say("sleep")
        verify(gate.win.visible)
        compare(gate.win.color, "#000000")
        compare(gate.helper.lines.length, 0)
        tryVerify(() => gate.helper.lines.indexOf("covered") >= 0, 2000)
        compare(find("prompt").visible, false)
        // it sleeps again under the same surface: the black is confirmed again.
        say("woke key 0")
        gate.timer.triggered()
        verify(gate.suspender.running)
        say("sleep")
        tryVerify(() => gate.helper.lines.filter(l => l === "covered").length === 2, 2000)
    }
    function test_power_uncovers_at_once() {
        asleep()
        say("woke power 0")
        verify(!gate.win.visible)
        verify(!gate.timer.running)
        compare(gate.helper.lines[gate.helper.lines.length - 1], "release")
    }
    function test_dots_fill_and_the_third_opens() {
        asleep()
        say("woke key 0")
        const prompt = find("prompt")
        compare(prompt.text, "Press any button three times")
        compare(prompt.lineCount, 1)
        compare(find("target").visible, false)
        say("press 115")
        compare(prompt.text, "Press volume up two more times")
        compare([0, 1, 2].map(i => find("dot" + i).filled), [true, false, false])
        say("press 115")
        compare([0, 1, 2].map(i => find("dot" + i).filled), [true, true, false])
        say("press 115")
        verify(!gate.win.visible)
    }
    function test_text_fits_the_tap_target() {
        asleep()
        say("woke touch 0")
        const target = find("target"), prompt = find("prompt")
        verify(target.visible)
        compare(target.width, 400)
        verify(prompt.width < target.width * 0.9, prompt.width)
    }
    function test_helper_gone_uncovers() {
        asleep()
        say("woke key 0")
        gate.helper.running = false
        verify(!gate.win.visible)
    }
    function test_refused_suspend_uncovers() {
        asleep()
        say("woke key 0")
        gate.timer.triggered()
        gate.suspender.exited(1, 0)
        verify(!gate.win.visible)
    }
    function test_critical_notification_uncovers() {
        gate.server = { trackedNotifications: { values: [] } }
        asleep()
        say("woke key 0")
        verify(gate.win.visible)
        gate.server = { trackedNotifications: { values: [{ urgency: 2 }] } }
        verify(!gate.win.visible)
    }
    function test_dark_lights_only_under_black() {
        gate.feed({ kind: "dark" })
        compare(Quickshell.ran, ["niri msg action power-off-monitors"])
        verify(!gate.win.visible)
        say("touched")
        verify(gate.win.visible)
        compare(Quickshell.ran.length, 1)
        tryCompare(Quickshell, "ran", ["niri msg action power-off-monitors", "niri msg action power-on-monitors"], 2000)
    }
}
