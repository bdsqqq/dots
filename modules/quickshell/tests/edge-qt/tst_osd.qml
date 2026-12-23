// the volume OSD in the real shell.qml, offscreen: the hide timer against a
// finger or a pointer, what a press does to it, and what it says of the
// volume. where it goes is ../../primitives/osd.test.ts. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Services.Pipewire
import "design" as Design

TestCase {
    id: test
    name: "osd"
    when: windowShown
    width: 100
    height: 100
    visible: true

    property var shell: null
    property var host: null
    property var touch: null

    Component { id: shellType; Shell {} }
    Component {
        id: sinkType
        QtObject {
            property int id: 7
            property QtObject audio: QtObject { property real volume: 0.5; property bool muted: false }
        }
    }
    readonly property var audio: Pipewire.defaultAudioSink ? Pipewire.defaultAudioSink.audio : null

    function init() {
        Quickshell.captures = true
        Pipewire.defaultAudioSink = sinkType.createObject(test)
        shell = shellType.createObject(test)
        for (const v of shell.data) {
            if (!("instances" in v)) continue
            for (const w of v.instances) if (typeof w.dismiss === "function") host = w
        }
        wait(50)
    }
    function cleanup() {
        shell.destroy()
        Pipewire.defaultAudioSink = null
        wait(30)
        compare(Design.Motion.active, 0)
    }
    function find(item, is) {
        if (is(item)) return item
        for (let i = 0; i < item.children.length; i++) {
            const got = find(item.children[i], is)
            if (got) return got
        }
        return null
    }
    function slider() { return find(host.contentItem, i => "tickSnapShare" in i) }
    // a point of the slider, `f` of the way to loud, in the window.
    function on(f) { const s = slider(); return s.mapToItem(null, s.width * f, s.height / 2) }
    function press(f) {
        const p = on(f)
        touch = touchEvent(host.contentItem)
        touch.press(0, host.contentItem, p.x, p.y).commit()
    }
    function drag(f) { const p = on(f); touch.move(0, host.contentItem, p.x, p.y).commit(); wait(16) }
    function lift(f) { const p = on(f); touch.release(0, host.contentItem, p.x, p.y).commit() }
    // a press of a volume button, as pipewire tells of it.
    function button(volume) { audio.volume = volume; tryVerify(() => host.visible, 500); wait(100) }

    function test_it_goes_by_itself() {
        button(0.55)
        wait(1500)
        verify(host.visible)
        tryVerify(() => !host.visible, 2000)
    }

    function test_a_finger_on_it_holds_the_timer() {
        button(0.55)
        press(0.5)
        wait(2600)
        verify(host.visible, "still there under a still finger")
        verify(!host.closing, "and not on its way out")
        for (let f = 0.5; f < 0.8; f += 0.05) drag(f)
        lift(0.8)
        fuzzyCompare(audio.volume, 0.8, 0.06)
        wait(1500)
        verify(host.visible, "the whole time again from the release")
        tryVerify(() => !host.visible, 2000)
    }
}
