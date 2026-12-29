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
        Design.Compositor.liveCapture = true
        Quickshell.screens = [Quickshell.screen]
        Quickshell.screen.width = 1280
        Quickshell.screen.height = 800
        Design.Compositor.scales.clear()
        view.outputScale = 0
        view.parked = false
        Design.Compositor.regionCapture = false
        Quickshell.captureWindow.devicePixelRatio = 1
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
        Quickshell.captureWindow.devicePixelRatio = 1.5
        glass.mapped = true
        tryCompare(view, "starts", count + 1)
        compare(view.captureRegion.width, 0)
        probe.scales.forScreen(Quickshell.screen).ratio = 1.5
        probe.streamUp = false
        compare(probe.scales.forScreen(Quickshell.screen).ratio, 0)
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

    function test_unmap_while_waiting_for_fractional_scale() {
        Design.Compositor.regionCapture = true
        const count = view.starts
        Quickshell.captureWindow.devicePixelRatio = 2
        glass.mapped = true
        glass.mapped = false
        Quickshell.captureWindow.devicePixelRatio = 1
        glass.mapped = true
        tryCompare(view, "starts", count + 1)
        compare(view.frameRegion.width, 0, "integer scale falls back before the deadline")
        compare(view.sourceSize, Qt.size(glass.width, glass.height))
        verify(!glass.timedOut)
    }

    function test_remap_counts_physical_pixels_data() {
        return [{ tag: "halves", dpr: 1.5, pixels: 1299 * 1200 },
                { tag: "quarters", dpr: 1.25, pixels: 1085 * 1000 }]
    }
    function test_remap_counts_physical_pixels(row) {
        Design.Compositor.regionCapture = true
        const fallbacks = view.fallbacks
        const count = view.starts
        for (let showing = 1; showing <= 3; ++showing) {
            Design.Compositor.scales.clear()
            Quickshell.captureWindow.devicePixelRatio = 2
            glass.mapped = true
            Quickshell.captureWindow.devicePixelRatio = 1
            compare(view.starts, count + showing - 1, "don't pick a protocol on a transient scale")
            Quickshell.captureWindow.devicePixelRatio = row.dpr
            compare(view.starts, count + showing, "request in the fractional-scale handler, before any swap")
            compare(view.sourceSize.width * view.sourceSize.height, row.pixels, "map " + showing)
            compare(view.fallbacks, fallbacks)
            verify(!glass.timedOut)
            glass.mapped = false
        }
    }

    function test_remembered_scale_is_immediate() {
        Design.Compositor.regionCapture = true
        const count = view.starts
        view.outputScale = 1.5
        Quickshell.captureWindow.devicePixelRatio = 2
        glass.mapped = true
        Quickshell.captureWindow.devicePixelRatio = 1.5
        compare(view.starts, count + 1)
        for (let showing = 2; showing <= 3; ++showing) {
            glass.mapped = false
            Quickshell.captureWindow.devicePixelRatio = 2
            glass.mapped = true
            compare(view.starts, count + showing)
            compare(view.sourceSize, Qt.size(1299, 1200))
            Quickshell.captureWindow.devicePixelRatio = 1
            verify(glass.revealed)
            Quickshell.captureWindow.devicePixelRatio = 1.5
            verify(!glass.mismatch)
        }
    }

    function test_rotate_keeps_the_panel() {
        Design.Compositor.regionCapture = true
        Quickshell.captureWindow.devicePixelRatio = 1.5
        glass.mapped = true
        const count = view.starts
        const texture = glass.texture
        compare(view.frameRegion, Qt.rect(414, 0, 866, 800))
        view.parked = true
        Quickshell.screen.width = 800
        Quickshell.screen.height = 1280
        wait(10)
        verify(glass.revealed)
        compare(glass.texture, texture)
        verify(!texture.live, "keep the accepted copy until portrait arrives")
        view.parked = false
        view.sourceSize = Qt.size(1200, 1299)
        tryCompare(view, "sourceSize", Qt.size(1200, 1920))
        verify(glass.revealed && glass.texture.live && !glass.cropped)
        compare(view.starts, count)
    }

    function test_parked_bar_turns_sideways() {
        Design.Compositor.regionCapture = true
        Quickshell.captureWindow.devicePixelRatio = 1.5
        const bar = createTemporaryObject(barType, this)
        const capture = bar.children.find(i => "captureSource" in i)
        compare(capture.sourceSize, Qt.size(1920, 128))
        capture.parked = true
        Quickshell.screen.width = 800
        Quickshell.screen.height = 1280
        wait(10)
        compare(capture.captureRegion, Qt.rect(0, 0, 800, 85))
        capture.parked = false
        capture.sourceSize = Qt.size(128, 1920)
        tryCompare(capture, "requests", 1)
        compare(capture.fallbacks, 0)
        compare(capture.sourceSize, Qt.size(1200, 128))
        compare(capture.starts, 1)
        verify(bar.cropped && bar.revealed)
    }

    Component {
        id: barType
        Primitives.Capture {
            screen: Quickshell.screen
            mapped: true
            mipmap: true
            compact: true
            region: Qt.rect(0, 0, width, 85)
        }
    }

    function test_uncropped_starts_immediately_data() {
        return [{ tag: "portrait", scale: 1.5 }, { tag: "integer", scale: 1 }, { tag: "double", scale: 2 }]
    }
    function test_uncropped_starts_immediately(row) {
        Design.Compositor.regionCapture = true
        Quickshell.screen.width = 800
        Quickshell.screen.height = 1280
        Quickshell.captureWindow.devicePixelRatio = row.scale
        if (row.scale !== 1.5) Design.Compositor.scales.forScreen(Quickshell.screen).ratio = row.scale
        const count = view.starts
        glass.mapped = true
        compare(view.starts, count + 1)
        compare(view.frameRegion.width, 0)
    }

    function test_mapped_window_refills_scale() {
        Design.Compositor.regionCapture = true
        Quickshell.captureWindow.devicePixelRatio = 1.5
        glass.mapped = true
        const entry = Design.Compositor.scales.forScreen(Quickshell.screen)
        entry.ratio = 1.5
        Design.Compositor.scales.clear()
        tryCompare(entry, "ratio", 1.5, 250)
        Quickshell.screen.width = 800
        Quickshell.screen.height = 1280
        tryCompare(entry, "ratio", 1.5, 250)
        Design.Compositor.regionCapture = false
        Design.Compositor.scales.clear()
        Design.Compositor.regionCapture = true
        tryCompare(entry, "ratio", 1.5, 250)
    }

    function test_stale_scale_never_paints_data() {
        return [{ tag: "live", live: true }, { tag: "frozen", live: false }]
    }
    function test_stale_scale_never_paints(row) {
        Design.Compositor.liveCapture = row.live
        Design.Compositor.regionCapture = true
        Design.Compositor.scales.forScreen(Quickshell.screen).ratio = 1.5
        view.outputScale = 1.25
        const count = view.starts
        const fallbacks = view.fallbacks
        glass.mapped = true
        compare(view.starts, count + 1)
        verify(glass.mismatch)
        verify(!glass.revealed && !glass.texture)
        Quickshell.captureWindow.devicePixelRatio = 1.25
        tryCompare(view, "fallbacks", fallbacks + 1)
        compare(view.starts, count + 1)
        compare(view.sourceSize, Qt.size(1600, 1000))
        verify(glass.revealed && !glass.cropped)
    }

    function test_output_identity_and_invalidation() {
        const a = Quickshell.screen
        const b = createTemporaryObject(screenType, this)
        const scales = Design.Compositor.scales
        Quickshell.screens = [a, b]
        scales.forScreen(a).ratio = 1.5
        scales.forScreen(b).ratio = 1.25
        compare(scales.forScreen(a).ratio, 1.5)
        b.width = 800
        b.width = 1280
        compare(scales.forScreen(b).ratio, 0)
        scales.forScreen(b).ratio = 1.25
        b.devicePixelRatio = 2
        compare(scales.forScreen(b).ratio, 0)
        scales.forScreen(b).ratio = 1.25
        b.orientation = 1
        compare(scales.forScreen(b).ratio, 0)
        compare(scales.forScreen(a).ratio, 1.5)
        Quickshell.screens = [b]
        compare(scales.forScreen(a), null)
        compare(scales.forScreen(b).ratio, 0)
    }

    Component {
        id: screenType
        QtObject {
            property string name: Quickshell.screen.name
            property int width: 1280
            property int height: 800
            property int orientation: 0
            property real devicePixelRatio: 1
        }
    }

    Component { id: probeType; Design.Probe {} }
}
