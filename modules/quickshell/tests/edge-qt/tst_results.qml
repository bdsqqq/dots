// launcher/ResultList.qml: its slots outlive the rows they show; and
// launcher/Runner.qml: a command that hangs doesn't hold up the rest. ./run.ts runs it.
import QtQuick
import QtQuick.Window
import QtTest
import Quickshell
import "design" as Design
import "launcher" as Launcher

Item {
    width: 400
    height: 300

    Launcher.ResultList {
        id: list
        width: parent.width
        height: parent.height
        topMargin: 52
        property var ran: []
        onActivated: row => ran.push(row.key)
    }

    TestCase {
        id: testCase
        name: "results"
        when: windowShown

        function rows(n, from) {
            const out = []
            for (let i = 0; i < n; i++) out.push({ key: "r" + (i + from), title: "row " + (i + from), subtitle: i % 2 ? "sub" : "", icon: i % 3 ? { kind: "app", name: "x" } : { kind: "symbol", name: "wifi" }, action: { kind: i % 4 ? "launch" : "enter" } })
            return out
        }
        function all() { return list.contentItem.children.filter(i => "opensStep" in i) }
        function shown() { return all().filter(i => i.visible).sort((a, b) => a.y - b.y) }
        function init() { list.height = 300; list.rows = rows(30, 0); list.contentY = -52; list.currentIndex = 0; list.ran = []; wait(20) }

        // px its rows are drawn below their place, and where the list is drawn to be scrolled.
        function past() { return list.contentItem.mapToItem(list, 0, 0).y + list.contentY }
        function drawn() { return -list.contentItem.mapToItem(list, 0, 0).y }
        readonly property real start: -list.topMargin
        readonly property real end: list.contentHeight - list.height
        function ends() { return [{ tag: "start", way: 1 }, { tag: "end", way: -1 }] }
        // fingers on the list from one end, `way` 1 pulls it past its start. every move
        // is checked: what is drawn goes the finger's way, by no more than it did.
        property var touch: null
        property var at: []
        function cleanup() {
            for (let i = 0; i < at.length; i++) if (at[i] !== undefined) lift(i)
            tryVerify(() => !list.moving && Design.Motion.active === 0)
        }
        property int way: 1
        // where it was in each frame.
        property var frames: []
        Connections {
            target: list.Window.window
            function onAfterSynchronizing(): void { testCase.frames.push(testCase.drawn()) }
        }
        function begin(way) {
            list.contentY = way > 0 ? start : end
            wait(20)
            at = []
            testCase.way = way
            touch = touchEvent(list)
        }
        function land(id) {
            const was = drawn()
            at[id] = way > 0 ? 40 : 260
            for (let i = 0; i < at.length; i++) if (i !== id && at[i] !== undefined) touch.stationary(i)
            touch.press(id, list, 100 + id * 100, at[id]).commit()
            return was
        }
        function pull(id, px, steps) {
            for (let n = 1; n <= steps; n++) {
                const was = drawn(), by = way * px / steps
                at[id] += by
                for (let i = 0; i < at.length; i++) if (i !== id && at[i] !== undefined) touch.stationary(i)
                frames = []
                touch.move(id, list, 100 + id * 100, at[id]).commit()
                // qt keeps a move for the next frame.
                wait(25)
                for (const y of frames.concat(drawn())) {
                    const went = was - y
                    verify(went * by > -0.01 && Math.abs(went) <= Math.abs(by) + 0.01, "step " + n + ": the finger " + by + ", the list " + went + " from " + was)
                }
            }
        }
        function lift(id) {
            const y = at[id]
            at[id] = undefined
            for (let i = 0; i < at.length; i++) if (at[i] !== undefined) touch.stationary(i)
            touch.release(id, list, 100 + id * 100, y).commit()
        }
        function still() {
            tryVerify(() => Math.abs(past()) < 0.001 && !list.moving && Design.Motion.active === 0)
            compare(list.contentY, Math.round(list.contentY))
        }

        function test_it_stretches_past_an_end_data() { return ends() }
        function test_it_stretches_past_an_end(data) {
            begin(data.way)
            const from = list.contentY, extent = list.contentHeight, slop = Application.styleHints.startDragDistance
            land(0)
            pull(0, slop + 50, 12)
            fuzzyCompare(past(), data.way * 30.9, 0.1)
            pull(0, 100, 10)
            fuzzyCompare(past(), data.way * 57.7, 0.1)
            // another finger changes nothing by landing or lifting.
            const was = past()
            land(1)
            wait(40)
            compare(past(), was)
            lift(1)
            wait(40)
            compare(past(), was)
            lift(0)
            still()
            compare(list.contentY, from)
            compare(list.contentHeight, extent)
            compare(list.ran.length, 0)
        }
        // its spring runs past home by less than a pixel, which isn't the other end.
        function test_caught_at_any_time_it_goes_on_from_there_data() {
            const out = []
            for (const e of ends()) for (const ms of [0, 30, 85, 150, 250, 300, 330, 352, 375, 400, 450]) out.push({ tag: e.tag + " after " + ms, way: e.way, ms: ms })
            return out
        }
        function test_caught_at_any_time_it_goes_on_from_there(data) {
            begin(data.way)
            land(0)
            pull(0, 120, 12)
            wait(150)
            lift(0)
            let least = 1
            for (const until = Date.now() + data.ms; Date.now() < until; wait(2)) least = Math.min(least, past() * data.way)
            verify(least > -0.001, "out at the other end: " + least)
            touch = touchEvent(list)
            const was = land(0)
            verify(Math.abs(drawn() - was) < 12, "caught")
            wait(20)
            pull(0, -160, 20)
            fuzzyCompare(past(), 0, 0.001)
            verify(Math.abs(list.contentY - (data.way > 0 ? start : end)) > 30, "scrolled: " + list.contentY)
            // and back past the end it left.
            pull(0, 220, 22)
            verify(past() * data.way > 20, "stretched again: " + past())
            wait(120)
            lift(0)
            still()
        }
        // whichever finger moves, through the end into the list and back, and after one is gone.
        function test_two_fingers_go_through_the_end_data() { return ends() }
        function test_two_fingers_go_through_the_end(data) {
            begin(data.way)
            const from = list.contentY
            land(0)
            pull(0, 120, 12)
            at[1] = undefined
            land(1)
            pull(1, 60, 6)
            pull(1, -260, 26)
            fuzzyCompare(past(), 0, 0.001)
            const into = Math.abs(list.contentY - from)
            verify(into > 60, "into the list: " + into)
            pull(1, 40, 4)
            fuzzyCompare(Math.abs(list.contentY - from), into - 40, 0.1)
            pull(0, -30, 3)
            fuzzyCompare(Math.abs(list.contentY - from), into - 10, 0.1)
            lift(0)
            wait(60)
            fuzzyCompare(Math.abs(list.contentY - from), into - 10, 0.1)
            pull(1, 160, 16)
            verify(past() * data.way > 20, "and out again: " + past())
            wait(120)
            lift(1)
            still()
            compare(list.contentY, from)
        }
        // its owner scrolls it under a finger: that goes on from there.
        function test_moved_under_a_finger() {
            begin(1)
            land(0)
            pull(0, 60, 6)
            pull(0, -100, 10)
            list.contentY += 200
            wait(40)
            const from = list.contentY
            pull(0, -30, 3)
            fuzzyCompare(list.contentY, from + 30, 0.1)
            wait(120)
            lift(0)
            still()
        }
        // let go with speed back into the list, it scrolls on: no step back, none double.
        function test_flicked_back_it_scrolls_on_data() { return ends() }
        function test_flicked_back_it_scrolls_on(data) {
            begin(data.way)
            land(0)
            pull(0, 140, 14)
            pull(0, -90, 6)
            let was = drawn()
            lift(0)
            for (let i = 0; i < 400 && (i < 20 || list.moving || Design.Motion.active > 0); i++) {
                wait(4)
                verify((drawn() - was) * data.way > -0.01, "went back: " + was + " to " + drawn())
                was = drawn()
            }
            still()
            verify(Math.abs(list.contentY - (data.way > 0 ? start : end)) > 10, "scrolled on: " + list.contentY)
        }
        // a flick brings its speed past the end; caught there, or let settle.
        function test_flicked_at_an_end_data() {
            return ends().concat(ends().map(e => ({ tag: e.tag + ", caught", way: e.way, caught: true })))
        }
        function test_flicked_at_an_end(data) {
            begin(data.way)
            const from = list.contentY
            list.contentY += data.way * 60
            land(0)
            pull(0, 60, 4)
            lift(0)
            let most = 0
            for (let i = 0; i < 300 && (i < 20 || list.moving || Design.Motion.active > 0); i++) {
                const now = past() * data.way
                verify(now > -0.001, "out at the other end: " + now)
                most = Math.max(most, now)
                if (data.caught && most > 2 && now < most) break
                wait(4)
            }
            verify(most > 2 && most < 60, "thrown: " + most)
            if (data.caught) {
                touch = touchEvent(list)
                land(0)
                wait(20)
                pull(0, -120, 30)
                fuzzyCompare(past(), 0, 0.001)
                verify(Math.abs(list.contentY - from) > 60, "scrolled: " + list.contentY)
                wait(120)
                lift(0)
                still()
            } else {
                still()
                compare(list.contentY, from)
            }
        }
        function test_a_mouse_stops_at_an_end_data() { return ends() }
        function test_a_mouse_stops_at_an_end(data) {
            begin(data.way)
            const from = list.contentY, y = data.way > 0 ? 60 : 240
            mousePress(list, 100, y)
            for (let i = 1; i <= 10; i++) { mouseMove(list, 100, y + data.way * i * 10, 16, Qt.LeftButton); compare(past(), 0) }
            compare(list.contentY, from)
            mouseRelease(list, 100, y + data.way * 100)
            still()
        }
        function test_rows_that_fit_dont_stretch_data() { return ends() }
        function test_rows_that_fit_dont_stretch(data) {
            list.rows = rows(3, 0)
            list.height = list.topMargin + list.contentHeight
            begin(data.way)
            const from = list.contentY
            land(0)
            for (let i = 1; i <= 10; i++) { wait(16); touch.move(0, list, 100, at[0] + data.way * i * 10).commit(); compare(past(), 0) }
            compare(list.contentY, from)
            at[0] += data.way * 100
            lift(0)
            still()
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
