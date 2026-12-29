import QtQuick
import QtTest
import "primitives" as Primitives
import "design" as Design

// when GlassBackdrop holds its wallpaper (~25MB decoded), and what it shows.
TestCase {
    id: test
    name: "Backdrop"
    when: windowShown

    readonly property url paper: Qt.resolvedUrl("wallpaper.jpg")
    readonly property url other: Qt.resolvedUrl("other.jpg")
    QtObject { id: one; property real width: 1920; property real height: 1200 }
    QtObject { id: two; property real width: 1200; property real height: 1920 }

    Component {
        id: glass
        Primitives.GlassBackdrop {
            id: root
            screen: one
            mapped: false
            wallpaper: test.paper
            readonly property Item image: Array.from(children).find(i => "autoTransform" in i)
            readonly property Item capture: Array.from(children).find(i => "captureSource" in i)
            readonly property Item provider: Array.from(children).find(i => "hideSource" in i)
            // every url the image was ever given, and every texture shown.
            property var asked: []
            property var shown: []
            function note(): void { if (image.source.toString() !== "") asked = asked.concat([image.source.toString()]) }
            function look(): void { shown = shown.concat([texture === null ? "black" : provider.sourceItem === image ? "wallpaper" : "capture"]) }
            onTextureChanged: look()
            Connections { target: root.image; function onSourceChanged() { root.note() } }
            Connections { target: root.provider; function onSourceItemChanged() { root.look() } }
            Component.onCompleted: note()
        }
    }

    function init(): void {
        Design.Compositor.probed = true
        Design.Compositor.liveCapture = true
        Design.Tokens.liveBackdrop = true
        Design.Tokens.liveBackdropPrefetchMs = 50
    }
    function make(props: var): var { return createTemporaryObject(glass, test, props ?? {}) }
    function face(g: var): string { return g.texture === null ? "black" : g.provider.sourceItem === g.image ? "wallpaper" : "capture" }
    function held(g: var): bool { return g.image.source.toString() !== "" || g.image.status !== Image.Null }
    function miss(g: var): void {
        g.mapped = true
        tryVerify(() => g.timedOut, 1000)
        tryCompare(g.image, "status", Image.Ready)
        compare(face(g), "wallpaper")
    }

    function test_working_capture_never_asks(): void {
        // wide apart, so a busy machine can't land the frame past it.
        Design.Tokens.liveBackdropPrefetchMs = 240
        const g = make()
        for (let i = 0; i < 3; i++) {
            g.mapped = true
            wait(30)
            verify(!g.revealed)
            g.capture.land()
            verify(g.revealed)
            compare(face(g), "capture")
            g.active = false
            g.active = true
            wait(300)
            g.mapped = false
        }
        compare(g.asked, [])
        compare(g.capture.sources, 3)
    }

    // past the prefetch, before the deadline: asked for, never shown, dropped.
    function test_frame_after_prefetch(): void {
        const g = make()
        g.mapped = true
        verify(!held(g))
        tryVerify(() => held(g), 1000, "")
        verify(!g.timedOut && !g.revealed)
        g.capture.land()
        compare(face(g), "capture")
        verify(!held(g))
        verify(g.shown.indexOf("wallpaper") < 0, g.shown)
        wait(300)
        compare(g.asked.length, 1)
    }

    // `liveBackdrop: false` needs no probe to know it.
    function test_kill_switch_loads_at_startup(): void {
        Design.Tokens.liveBackdrop = false
        Design.Compositor.probed = false
        Design.Compositor.liveCapture = false
        const g = make()
        verify(held(g))
        tryCompare(g.image, "status", Image.Ready)
        Design.Compositor.probed = true
        g.mapped = true
        verify(g.revealed)
        compare(face(g), "wallpaper")
        compare(g.asked.length, 1)
    }

    // `live` is false until then: not a reason to load.
    function test_probe_pending(): void {
        Design.Tokens.liveBackdropPrefetchMs = 240
        Design.Compositor.probed = false
        Design.Compositor.liveCapture = false
        const g = make()
        wait(50)
        g.mapped = true
        wait(50)
        verify(!g.revealed)
        Design.Compositor.liveCapture = true
        Design.Compositor.probed = true
        g.capture.land()
        verify(g.revealed)
        compare(face(g), "capture")
        compare(g.asked, [])
    }

    function test_probe_stalled(): void {
        Design.Compositor.probed = false
        Design.Compositor.liveCapture = false
        const g = make()
        miss(g)
        verify(g.revealed)
        // a live answer after that: the wallpaper until its frame.
        Design.Compositor.liveCapture = true
        Design.Compositor.probed = true
        compare(face(g), "wallpaper")
        g.capture.land()
        compare(face(g), "capture")
        verify(!held(g))
    }

    function test_missed_deadline(): void {
        const g = make()
        g.mapped = true
        verify(!held(g) && !g.revealed)
        // decoded or not, it isn't shown before the deadline.
        tryVerify(() => held(g), 1000)
        verify(!g.revealed)
        compare(face(g), "black")
        tryVerify(() => g.revealed, 1000)
        verify(g.timedOut)
        tryCompare(g.image, "status", Image.Ready)
        compare(face(g), "wallpaper")
        compare(g.crop.width, 2807)
        fuzzyCompare(g.crop.y, (2251 - 2807 / 1.6) / 2, 1e-6)
        g.mapped = false
        verify(!held(g))
        // the next showing starts over.
        g.mapped = true
        verify(!g.revealed && !held(g))
        g.capture.land()
        compare(face(g), "capture")
        compare(g.asked.length, 1)
    }

    function test_late_frame(): void {
        const g = make()
        miss(g)
        g.capture.land()
        verify(g.revealed)
        compare(face(g), "capture")
        verify(!held(g))
        // unmapping drops the frame first: not a miss.
        g.mapped = false
        compare(g.asked.length, 1)
    }

    function test_frozen(): void {
        Design.Compositor.liveCapture = false
        const g = make()
        tryCompare(g.image, "status", Image.Ready)
        for (let i = 0; i < 2; i++) {
            g.mapped = true
            verify(g.revealed)
            compare(face(g), "wallpaper")
            g.mapped = false
        }
        // held between showings: the next one has it at once.
        compare(g.asked.length, 1)
        compare(g.capture.sources, 0)
    }

    function test_frozen_while_mapped_data(): var { return [{ tag: "in time", late: false }, { tag: "after a late frame", late: true }] }
    function test_frozen_while_mapped(d: var): void {
        const g = make()
        g.mapped = true
        if (d.late) tryVerify(() => g.timedOut, 1000)
        g.capture.land()
        verify(!held(g))
        Design.Compositor.liveCapture = false
        verify(g.revealed)
        g.shown = []
        tryCompare(g.image, "status", Image.Ready)
        compare(face(g), "wallpaper")
        verify(g.shown.indexOf("capture") < 0, g.shown)
        compare(g.capture.captureSource, one)
        compare(g.capture.sources, 1)
        // and live again: the held frame, and the image goes.
        Design.Compositor.liveCapture = true
        compare(face(g), "capture")
        verify(!held(g))
        compare(g.capture.sources, 1)
    }

    // turning `live` off doesn't cancel a frame already asked for, and that one
    // may have the glass in it.
    function test_pending_frame_after_freeze_data(): var { return [{ tag: "timed out", late: true }, { tag: "before the deadline", late: false }] }
    function test_pending_frame_after_freeze(d: var): void {
        const g = make()
        g.mapped = true
        if (d.late) tryVerify(() => g.timedOut, 1000)
        Design.Compositor.liveCapture = false
        // a fresh url: still decoding when the frame lands.
        g.wallpaper = other
        g.shown = []
        g.capture.land()
        verify(g.revealed && face(g) !== "capture")
        tryCompare(g.image, "status", Image.Ready)
        compare(face(g), "wallpaper")
        verify(g.shown.indexOf("capture") < 0, g.shown)
        compare(g.capture.captureSource, one)
        compare(g.capture.sources, 1)
    }

    // no wallpaper, frozen: in time it shows, late it is the glass itself.
    function test_capture_only_frozen_data(): var { return [{ tag: "in time", late: false }, { tag: "late", late: true }] }
    function test_capture_only_frozen(d: var): void {
        Design.Compositor.liveCapture = false
        const g = make({ wallpaper: "" })
        g.mapped = true
        if (d.late) tryVerify(() => g.timedOut, 1000)
        g.capture.land()
        verify(g.revealed)
        compare(face(g), d.late ? "black" : "capture")
        compare(g.asked, [])
    }

    function test_url_change(): void {
        const g = make()
        g.wallpaper = other
        compare(g.asked, [])
        miss(g)
        compare(g.image.source, other)
        g.wallpaper = paper
        tryCompare(g.image, "status", Image.Ready)
        compare(g.image.source, paper)
        g.wallpaper = ""
        verify(!held(g))
        compare(face(g), "black")
    }

    function test_unreadable(): void {
        Design.Compositor.liveCapture = true
        const g = make({ wallpaper: Qt.resolvedUrl("missing.jpg") })
        g.mapped = true
        g.capture.land()
        ignoreWarning(/Cannot open/)
        Design.Compositor.liveCapture = false
        tryCompare(g.image, "status", Image.Error)
        verify(g.revealed)
        compare(face(g), "black")
    }

    function test_screen_change(): void {
        const g = make()
        g.mapped = true
        g.capture.land()
        g.screen = two
        verify(!g.revealed && !held(g))
        g.capture.land()
        compare(face(g), "capture")
        g.mapped = false
        miss(g)
        verify(g.crop.width < 2807)
        g.screen = one
        compare(face(g), "wallpaper")
        compare(g.crop.width, 2807)
    }
}
