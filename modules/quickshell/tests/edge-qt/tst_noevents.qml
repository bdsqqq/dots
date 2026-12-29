// input goes on when event code (../../primitives/events.ts) throws, as it does
// while a copy is half done: the real shell.qml, with every event call broken
// (run.ts), as it begins or as it ends.
import QtQuick
import QtTest
import Quickshell
import "design" as Design
import "primitives/FrameLogic.js" as Logic

ShellCase {
    id: test
    name: "noevents"
    function initTestCase() { Quickshell.navigation = "1" }
    function both() { return [{ tag: "begin", at: "begin" }, { tag: "end", at: "end" }] }

    function test_surfaces_data() { return both() }
    function test_surfaces(d) {
        Logic.breakEvents(d.at)
        for (let i = 0; i < 2; i++) for (const [owner, name, target] of [["launcher", "launcher", "launcher"], ["controls", "control-center", "control-center"], ["center", "notification-center", "notifications"]]) {
            open(owner)
            compare(shell.surfaces.wanted, owner)
            ipc(target, "close")
            rest()
            compare(shell.surfaces.wanted, "none")
        }
        verify(Logic.eventsBroke() > 0)
    }
    function test_the_center_is_pulled_twice_data() { return both() }
    function test_the_center_is_pulled_twice(d) {
        Logic.breakEvents(d.at)
        for (let i = 0; i < 2; i++) {
            finger(i, 1277, 400).to(1200, 400).to(960, 400).up()
            rest()
            compare(shell.surfaces.wanted, "center")
            ipc("notifications", "close")
            rest()
            compare(shell.surfaces.wanted, "none")
        }
        verify(Logic.eventsBroke() > 0)
    }
    function test_a_workspace_swipe_ends_data() { return both() }
    function test_a_workspace_swipe_ends(d) {
        Logic.breakEvents(d.at)
        const feedback = host("edge-feedback")
        for (let i = 0; i < 2; i++) {
            finger(i, 4, 440).to(4, 320).up()
            const process = feedback.queue[0]
            verify(process)
            process.exited(1, 0)
            process.running = false
            tryCompare(feedback, "visible", false)
            compare(feedback.queue.length, 0)
            compare(feedback.nav.swipe.fingers, 0)
        }
        verify(Logic.eventsBroke() > 0)
    }
    function test_a_notice_still_arrives_and_goes() {
        Logic.breakEvents("begin")
        const n = send()
        verify(n.tracked)
        ipc("notifications", "open")
        rest()
        compare(shell.surfaces.wanted, "center")
        verify(Logic.eventsBroke() > 0)
    }
}
