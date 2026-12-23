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
            property QtObject audio: QtObject { property real volume: 0.4; property bool muted: false }
        }
    }
    readonly property var audio: Pipewire.defaultAudioSink ? Pipewire.defaultAudioSink.audio : null

    function init() {
        Quickshell.captures = true
        Pipewire.defaultAudioSink = sinkType.createObject(test)
        shell = shellType.createObject(test)
        for (const v of shell.data) {
            if (!("instances" in v)) continue
            for (const w of v.instances) if ("placedOn" in w) host = w
        }
        wait(50)
    }
    function cleanup() {
        shell.destroy()
        Pipewire.defaultAudioSink = null
        Quickshell.screen.width = 1280
        Quickshell.screen.height = 800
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

    function osd() { return find(host.contentItem, i => "sink" in i && "opened" in i) }
    function middle() { const p = on(0.5); return Math.round(p.x) + "," + Math.round(p.y) }
    function turn(transform, width, height) {
        Quickshell.screen.width = width
        Quickshell.screen.height = height
        host.width = width
        host.height = height
        const r = shell.data.find(d => "displaysPrimary" in d)
        r.states = Object.assign({}, r.states, { displays: { outputs: [{ name: "eDP-1", builtin: true, enabled: true, transform: transform }] } })
        wait(30)
    }
    function rest() { tryCompare(Design.Motion, "active", 0, 3000) }

    function test_a_press_during_a_drag() {
        button(0.3)
        press(0.3)
        drag(0.5)
        const seen = slider().visualValue
        verify(find(osd(), i => i.text === Math.round(seen * 100) + "%"), "the number is the knob's")
        wait(1500)
        audio.volume = 0.35
        wait(1500)
        verify(host.visible && !host.closing)
        fuzzyCompare(slider().visualValue, seen, 0.001, "the knob stays with the finger")
        compare(audio.volume, 0.35)
        lift(0.5)
        fuzzyCompare(audio.volume, 0.5, 0.03)
    }

    function test_a_press_starts_the_time_over() {
        button(0.5)
        wait(1500)
        button(0.55)
        wait(1500)
        verify(host.visible && !host.closing)
        tryVerify(() => !host.visible, 2000)
    }

    function test_the_slider_opens_in_place() {
        turn("normal", 1280, 800)
        button(0.5)
        compare(osd().opened, false)
        compare(osd().outline.rect.height, 24)
        const at = middle()
        compare(at, "1144,20")
        press(0.5)
        for (let i = 0; i < 12; i++) { wait(16); compare(middle(), at) }
        rest_held()
        compare(osd().outline.rect.height, 84 + 8)
        lift(0.5)
        rest()
        compare(osd().opened, true, "open until it leaves")
        tryVerify(() => !host.visible, 3000)
        button(0.55)
        compare(osd().opened, false, "and a slider again next time")
    }
    function rest_held() { tryVerify(() => Design.Motion.active === 0, 3000) }

    function test_a_pointer() {
        turn("normal", 1280, 800)
        // parked where it comes up: no reason to stay.
        mouseMove(host.contentItem, 1144, 20)
        button(0.5)
        tryVerify(() => !host.visible, 3000)
        button(0.55)
        mouseMove(host.contentItem, 1100, 20)
        mouseMove(host.contentItem, 1110, 22)
        verify(osd().held)
        compare(osd().opened, false)
        wait(2600)
        verify(host.visible && !host.closing)
        mouseMove(host.contentItem, 300, 400)
        verify(!osd().held)
        tryVerify(() => !host.visible, 3000)
    }

    function test_muted_and_above_100() {
        button(0.5)
        audio.muted = true
        wait(100)
        compare(slider().enabled, false)
        verify(slider().opacity < 0.6)
        press(0.8)
        wait(50)
        compare(osd().opened, true, "it still opens")
        lift(0.8)
        compare(audio.volume, 0.5)
        audio.muted = false
        audio.volume = 1
        wait(50)
        const full = String(slider().ink.fill)
        compare(osd().over, 0)
        audio.volume = 1.05
        wait(50)
        verify(String(slider().ink.fill) !== full)
        verify(find(osd(), i => i.text === "105%"))
    }

    function test_turned_under_a_finger_sets_nothing() {
        turn("normal", 1280, 800)
        button(0.5)
        press(0.5)
        drag(0.7)
        turn("90", 800, 1280)
        wait(50)
        verify(!slider().pressed)
        compare(audio.volume, 0.5)
        compare(middle(), "780,1144")
        verify(on(1).y < on(0).y, "louder is up")
        touch.release(0, host.contentItem, 10, 10).commit()
        compare(audio.volume, 0.5)
    }

    function test_an_owner_takes_the_screen_mid_drag() {
        button(0.5)
        press(0.5)
        drag(0.8)
        shell.request("launcher", true)
        verify(!host.visible)
        wait(50)
        touch.release(0, host.contentItem, 10, 10).commit()
        compare(audio.volume, 0.5)
        shell.request("launcher", false)
        tryVerify(() => !shell.surfaces.settling, 3000)
        rest()
    }

    function test_the_bar_pushes_it_down_not_under_a_finger() {
        turn("normal", 1280, 800)
        button(0.5)
        press(0.5)
        shell.barVisible = true
        wait(50)
        compare(middle(), "1144,20")
        lift(0.5)
        wait(50)
        compare(middle(), "1144,60")
        shell.barVisible = false
        rest()
    }

    Component {
        id: noticeType
        QtObject {
            property int id: 1
            property string summary: "n"
            property string body
            property string appName: "T"
            property string desktopEntry
            property string appIcon
            property string image
            property var actions: []
            property var hints: ({})
            property int urgency: 1
            property real expireTimeout: 600000
            property bool tracked
            signal closed(int reason)
            function expire() { closed(1) }
            function dismiss() { closed(2) }
        }
    }
    function popups() {
        for (const v of shell.data) if ("instances" in v) for (const w of v.instances) if ("stackTop" in w) return w
    }
    function notify() { shell.data.find(d => "trackedNotifications" in d).notification(noticeType.createObject(shell)); wait(100) }

    function test_notices_that_were_there_first() {
        turn("normal", 1280, 800)
        notify()
        const top = popups().stackTop
        button(0.5)
        compare(popups().stackTop, top)
        const r = osd().reserved
        verify(r.x + r.width - host.spill <= popups().stackX - 8, "beside them")
        compare(osd().place.edge, "top")
        rest()
    }

    function test_a_notice_that_comes_after() {
        turn("normal", 1280, 800)
        button(0.5)
        notify()
        compare(middle(), "1144,20")
        verify(popups().stackTop >= osd().reserved.y + osd().reserved.height)
        verify(popups().maxHeight > 400)
        rest()
    }

    Component { id: screenType; QtObject { property string name: "DP-1"; property real width: 1920; property real height: 1080 } }
    function test_two_outputs() {
        turn("normal", 1280, 800)
        const monitor = screenType.createObject(test)
        Quickshell.screens = [Quickshell.screen, monitor]
        wait(50)
        const hosts = []
        for (const v of shell.data) if ("instances" in v) for (const w of v.instances) if ("placedOn" in w) hosts.push(w)
        compare(hosts.length, 2)
        const panel = hosts.find(h => h.screen.name === "eDP-1"), other = hosts.find(h => h.screen.name === "DP-1")
        audio.volume = 0.5
        tryVerify(() => panel.visible, 500)
        verify(!other.visible)
        panel.hide()
        other.width = 1920
        other.height = 1080
        // the monitor is primary: there, where no button is.
        shell.data.find(d => "displaysPrimary" in d).displaysPrimary = "DP-1"
        audio.volume = 0.6
        tryVerify(() => other.visible, 500)
        wait(50)
        verify(!panel.visible)
        compare(other.turned, "")
        compare(other.place.edge, "bottom")
        compare(other.place.along, 960)
        other.hide()
        Quickshell.screens = [Quickshell.screen]
        wait(50)
        rest()
    }

    function test_a_hanging_panel_leaves_into_the_bezel() {
        turn("normal", 1280, 800)
        button(0.5)
        press(0.5)
        rest_held()
        compare(osd().away, 0)
        lift(0.5)
        tryVerify(() => host.closing, 3000)
        let away = 0
        while (host.visible) { away = Math.max(away, osd().away); wait(4) }
        verify(away > 75, "went " + away)
        // the slider alone just fades.
        button(0.55)
        tryVerify(() => host.closing, 3000)
        while (host.visible) { compare(osd().away, 0); wait(4) }
        rest()
    }
}
