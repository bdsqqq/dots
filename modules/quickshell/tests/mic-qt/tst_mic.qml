import QtQuick
import QtTest
import Quickshell.Io
import Quickshell.Services.Pipewire
import "verticals" as P
import "verticals/Logic.js" as Logic

TestCase {
    name: "mic"
    property var book: null
    property var avail: null
    property int generation: 0
    property int published: 0
    property var p: null
    property var a: null
    property var b: null
    Component { id: provider; P.MicProvider {} }
    Component { id: node; PwNode {} }
    Component { id: tracker; PwObjectTracker {} }
    Connections {
        target: p
        function onReadbackChanged() { published++; adopt() }
        function onFailed(request, reason) { book = Logic.failRequest(book, request, reason) }
    }
    function adopt() { avail = Logic.adoptIn("mic", p.readback, ++generation); book = Logic.observeIn(book, "mic", avail) }
    function word() { return Logic.slotOf(Logic.emptyBook, "mic", avail).summary }
    function status(id) { const s = Logic.statusIn(book, id); return s.phase + (s.reason ? " " + s.reason : "") }
    function text(m) { return m ? "Volume: 1.00 [MUTED]\n" : "Volume: 1.00\n" }
    // every running wpctl reads the truth of the default input.
    function answer() { for (const x of Procs.live.slice()) x.end(text(Pipewire.defaultAudioSource.truth)) }
    function settle() { for (let i = 0; i < 4; i++) { wait(50); answer() } wait(0) }
    function press(m) {
        const r = Logic.invokeIn(book, "mic", "setMuted", { id: avail.state.current.id, muted: m }, avail, 0)
        book = r.book
        p.dispatch(r.dispatch.request, "setMuted", r.dispatch.target)
        return r.dispatch.request
    }
    function untilOver(r) { for (let i = 0; i < 16 && status(r) === "pending"; i++) { wait(260); answer() } }

    function init() {
        Procs.live = []; Procs.log = []; book = Logic.emptyBook
        a = node.createObject(null, { id: 56, name: "a" })
        b = node.createObject(null, { id: 70, name: "b" })
        Pipewire.nodes.values = [a, b]
        Pipewire.defaultAudioSource = a
        p = provider.createObject(this)
        adopt()
        settle()
        compare(word(), "On")
    }
    function cleanup() { p.destroy(); wait(20) }

    function test_outsideMuteAndUnmute() {
        a.outside(true); settle(); compare(word(), "Muted")
        a.outside(false); verify(word() !== "Muted", word())
        settle(); compare(word(), "On")
    }
    function test_press() {
        let r = press(true); settle()
        compare(status(r), "applied"); compare(word(), "Muted")
        r = press(false); settle()
        compare(status(r), "applied"); compare(word(), "On")
        compare(a.writes, [true, false]); compare(b.writes, [])
        verify(!Procs.log.some(x => x.indexOf("set-mute") >= 0))
    }
    // quickshell keeps "muted" after a write pipewire rejected.
    function rejected() {
        a.rejects = true
        const r = press(true); untilOver(r)
        compare(status(r), "failed driver"); compare(word(), "On")
        compare(a.audio.muted, true); compare(a.truth, false)
        a.rejects = false; a.writes = []
    }
    function test_S8_retryAfterSomeoneElseMuted() {
        rejected(); a.outside(true)
        const r = press(true); settle()
        compare(a.writes, []); compare(status(r), "applied"); compare(word(), "Muted")
    }
    function test_S8_retryWhileStillLive() {
        rejected()
        const r = press(true); settle()
        compare(a.writes, [true]); compare(status(r), "applied"); compare(word(), "Muted")
    }
    function test_S8_unmuteWhatQuickshellMissed() {
        a.outside(true, false); a.outside(true, false)
        const other = press(true); settle() // the cache agrees, wpctl confirms
        compare(status(other), "applied")
        a.outside(false); settle(); a.outside(true, false); a.writes = []
        const r = press(false); settle(); untilOver(r)
        verify(a.writes.indexOf(true) < 0, String(a.writes))
    }
    function test_S8_heldElsewhere() {
        const t = tracker.createObject(this, { objects: [a] })
        rejected()
        const r = press(true); untilOver(r)
        compare(a.writes, []); compare(status(r), "failed driver"); compare(word(), "On")
        t.destroy()
    }
    function test_S9_otherStreams() {
        published = 0
        for (let i = 0; i < 100; i++) {
            const s = node.createObject(null, { id: 100 + i, isStream: true })
            Pipewire.nodes.values = [a, b, s]
            Pipewire.nodes.values = [a, b]
            s.destroy()
        }
        compare(published, 0)
        Pipewire.nodes.values = [a]
        compare(published, 1); compare(avail.state.sources.length, 1)
    }
    function test_S10_killedReader() {
        const r = press(true)
        tryVerify(() => Procs.live.length > 0)
        a.outside(true)
        Procs.live[0].buffered = text(true)
        tryVerify(() => Procs.live.length === 0, 2000) // the deadline killed it
        verify(status(r) !== "applied", status(r)); verify(word() !== "Muted", word())
        untilOver(r); compare(status(r), "applied")
    }
    function test_S10_failedReader() {
        const r = press(true)
        tryVerify(() => Procs.live.length > 0)
        Procs.live[0].end(text(true), 1); wait(0)
        verify(status(r) !== "applied", status(r))
        untilOver(r); compare(status(r), "applied")
    }
    function test_hangingReaderIsGivenUp() {
        a.outside(false); a.outside(true)
        tryVerify(() => avail.status === "unavailable", 6000)
    }
    function test_lateReadingCannotBringMutedBack() {
        const r = press(true)
        tryVerify(() => Procs.live.length > 0)
        const old = Procs.live[0] // looked while muted, hasn't printed yet
        a.outside(false)
        old.end(text(true))
        verify(word() !== "Muted", word()); verify(status(r) !== "applied", status(r))
    }
    function test_anotherDefaultAndBack() {
        const r = press(true)
        Pipewire.defaultAudioSource = b; Pipewire.defaultAudioSource = a
        settle(); compare(status(r), "failed disappeared")
    }
    function test_unplugged() {
        const r = press(true)
        Pipewire.nodes.values = []; Pipewire.defaultAudioSource = null
        compare(status(r), "failed disappeared"); compare(avail.status, "unavailable")
    }
    function test_atRestNothingRuns() {
        const n = Procs.log.length
        wait(1000)
        compare(Procs.live.length, 0); compare(Procs.log.length, n)
    }
}
