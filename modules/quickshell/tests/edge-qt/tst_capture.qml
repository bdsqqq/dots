import QtQuick
import QtTest
import Quickshell
import "design" as Design
import "primitives" as Primitives

TestCase {
    name: "capture"
    when: windowShown

    Primitives.Capture {
        id: glass
        screen: Quickshell.screen
        glassColumn: 346
        mapped: false
    }
    readonly property var view: glass.children.find(i => "captureSource" in i)

    function cleanup() {
        glass.mapped = false
        Design.Compositor.regionCapture = false
        Quickshell.screen.devicePixelRatio = 1
        Quickshell.run = null
    }

    function test_restart_and_reprobe() {
        // The same shell sees the old executable, then a new one on replay.
        let proc
        Quickshell.run = p => { proc = p }
        const probe = createTemporaryObject(probeType, this)
        probe.streamUp = true
        function reply(mode) {
            proc.running = false
            proc.stdout.text = "ok stamp|" + mode + "|niri\n"
            proc.stdout.streamFinished()
            // No hide rule: the marker must not grant live capture.
            verify(!probe.liveCapture)
            Design.Compositor.regionCapture = probe.regionCapture
        }
        reply("ext")
        const count = view.starts
        Quickshell.screen.devicePixelRatio = 1.5
        glass.mapped = true
        tryCompare(view, "starts", count + 1)
        compare(view.captureRegion.width, 0)
        probe.streamUp = false
        probe.streamUp = true
        probe.configEvent()
        reply("wlr")
        verify(probe.regionCapture)
        compare(view.starts, count + 1)
        compare(view.captureRegion.width, 0)
        glass.mapped = false
        glass.mapped = true
        tryCompare(view, "starts", count + 2)
        compare(view.frameRegion.width, 866)
        probe.configEvent()
        reply("ext")
        compare(view.captureRegion.width, 866)
        compare(view.starts, count + 2)
    }

    Component { id: probeType; Design.Probe {} }
}
