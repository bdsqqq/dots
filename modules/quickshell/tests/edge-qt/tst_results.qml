// launcher/ResultList.qml: its slots outlive the rows they show; and
// launcher/Runner.qml: a command that hangs doesn't hold up the rest. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import "design" as Design
import "launcher" as Launcher

Item {
    width: 400
    height: 300

    Launcher.ResultList {
        id: list
        anchors.fill: parent
        topMargin: 52
        property var ran: []
        onActivated: row => ran.push(row.key)
    }

    TestCase {
        name: "results"
        when: windowShown

        function rows(n, from) {
            const out = []
            for (let i = 0; i < n; i++) out.push({ key: "r" + (i + from), title: "row " + (i + from), subtitle: i % 2 ? "sub" : "", icon: i % 3 ? { kind: "app", name: "x" } : { kind: "symbol", name: "wifi" }, action: { kind: i % 4 ? "launch" : "enter" } })
            return out
        }
        function all() { return list.contentItem.children.filter(i => "opensStep" in i) }
        function shown() { return all().filter(i => i.visible).sort((a, b) => a.y - b.y) }
        function init() { list.rows = rows(30, 0); list.contentY = -52; list.currentIndex = 0; list.ran = []; wait(20) }

        function test_it_stretches_past_its_start() {
        const past = () => list.contentItem.mapToItem(list, 0, 0).y + list.contentY
        const at = list.contentY, extent = list.contentHeight
        const t = touchEvent(list)
        t.press(0, list, 100, 100).commit()
        for (let i = 1; i <= 10; i++) { wait(16); t.move(0, list, 100, 100 + i * 10).commit() }
        wait(40)
        verify(past() > 40 && past() < 50, "stretched: " + past())
        // another finger changes nothing by landing or lifting.
        const was = past()
        t.stationary(0).press(1, list, 200, 100).commit()
        wait(40)
        compare(past(), was)
        t.stationary(0).release(1, list, 200, 100).commit()
        wait(40)
        compare(past(), was)
        t.release(0, list, 100, 100 + 100).commit()
        tryVerify(() => past() === 0 && !list.moving)
        compare(Design.Motion.active, 0)
        compare(list.contentY, at)
        compare(list.contentHeight, extent)
            compare(list.ran.length, 0)
        }
        function test_every_row_in_view_is_its_own() {
            for (const y of [-52, 0, 37.5, 500, list.contentHeight - list.height]) {
                list.contentY = y
                for (const s of shown()) {
                    compare(s.y, s.index * 46)
                    compare(s.modelData.key, "r" + s.index)
                }
                for (let i = 0; i < 30; i++) if (i * 46 + 44 > y && i * 46 < y + list.height) verify(shown().some(s => s.index === i), i + " at " + y)
            }
        }
        function test_a_key_makes_no_new_rows() {
            const had = all()
            for (const n of [3, 0, 200, 1, 30]) {
                list.rows = rows(n, n)
                compare(shown().length, Math.min(n, had.length))
                compare(shown().map(s => s.modelData.key).join(), rows(Math.min(n, had.length), n).map(r => r.key).join())
            }
            const now = all()
            compare(now.length, had.length)
            for (let i = 0; i < now.length; i++) verify(now[i] === had[i])
        }
        function test_a_tap_runs_its_row() {
            mouseClick(list, 200, 52 + 46 * 2 + 10)
            compare(list.ran.join(), "r2")
        }
        function test_a_resting_pointer_stays_on_its_row() {
            mouseMove(list, 200, 52 + 46 * 2 + 10)
            for (const n of [30, 20, 30]) {
                list.rows = rows(n, n)
                wait(50)
                compare(shown()[2].body.children[0].paint, list.ink.hover)
            }
            mouseMove(list, 200, 10)
        }
        // as when the row pressed was destroyed with the old rows.
        function test_a_press_is_not_for_the_rows_that_replace_it() {
            mousePress(list, 200, 52 + 46 + 10)
            list.rows = rows(30, 100)
            mouseRelease(list, 200, 52 + 46 + 10)
            compare(list.ran.length, 0)
            mouseClick(list, 200, 52 + 46 + 10)
            compare(list.ran.join(), "r101")
        }
    }

    Loader { id: runner; source: "launcher/Runner.qml" }
    TestCase {
        name: "runner"
        // stubs/Quickshell/Io/Process.qml: nothing here is really run.
        property var started: []
        function init() {
            started = []
            Quickshell.launched = []
            Quickshell.run = p => started.push(p)
            runner.item.stepLimit = 300
        }
        function cleanup() { Quickshell.run = null }
        function ran() { return started.map(p => p.command.join(" ")).join() }

        function test_a_hung_command_holds_nothing_up() {
            const r = runner.item
            r.run("hung", "bluetooth", [["bluetoothctl", "power", "on"], ["never"]])
            r.run("next", "wi-fi", [["nmcli"]])
            compare(ran(), "bluetoothctl power on")
            r.run("poweroff", "shut down", [["systemctl", "poweroff"]])
            compare(ran(), "bluetoothctl power on,systemctl poweroff")
            const hung = started[0]
            tryCompare(hung, "killed", 9)
            compare(ran(), "bluetoothctl power on,systemctl poweroff,nmcli")
            compare(Quickshell.launched[0].slice(-2)[0], "bluetooth")
        }
    }
}
