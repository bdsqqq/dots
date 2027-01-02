// the volume OSD in the real shell.qml, offscreen: the hide timer against a
// finger or a pointer, what a press does to it, and what it says of the
// volume. where it goes is ../../primitives/osd.test.ts. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Services.Pipewire
import Touch
import "design" as Design
import "verticals" as Verticals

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
    // `volume` is quickshell's word, which is whatever was last written to it;
    // `truth` is pipewire's, and a `deaf` one takes no write. a `fixed` one doesn't
    // even seem to.
    Component {
        id: sinkType
        QtObject {
            property int id: 7
            property string name: "sink"
            property bool isSink: true
            property bool isStream: false
            property bool ready: true
            property bool deaf: false
            property bool fixed: false
            property real truth: 0.4
            property QtObject audio: QtObject { property real volume: 0.4; property bool muted: false; onVolumeChanged: if (fixed) volume = truth; else if (!deaf) truth = volume }
        }
    }
    Component { id: soundType; Verticals.Sound {} }
    Component { id: laterType; Timer { interval: 8; running: true } }
    function use(sink) { Pipewire.nodes.values = sink ? [sink] : []; Pipewire.defaultAudioSink = sink }
    // wpctl, some ms later, unless it was killed.
    function wpctl(process) {
        if (process.command[0] !== "wpctl") return
        const later = laterType.createObject(test)
        later.triggered.connect(() => {
            later.destroy()
            let alive = false
            try { alive = process.running } catch (e) {}
            if (!alive) return
            const cmd = process.command
            const sink = Pipewire.nodes.values.find(n => String(n.id) === cmd[2])
            if (sink && cmd[1] === "set-volume" && !sink.deaf) sink.audio.volume = Number(cmd[3])
            if (process.stdout) {
                process.stdout.text = sink ? "Volume: " + sink.truth.toFixed(2) + (sink.audio.muted ? " [MUTED]" : "") + "\n" : ""
                process.stdout.streamFinished()
            }
            process.exited(0, 0)
            process.running = false
        })
    }
    Touch { id: fingers }
    readonly property var audio: Pipewire.defaultAudioSink ? Pipewire.defaultAudioSink.audio : null

    function init() {
        Quickshell.captures = true
        Quickshell.glass = false
        Quickshell.run = wpctl
        use(sinkType.createObject(test))
        shell = shellType.createObject(test)
        const registry = shell.data.find(d => "displaysPrimary" in d)
        registry.sound = soundType.createObject(shell)
        for (const v of shell.data) {
            if (!("instances" in v)) continue
            for (const w of v.instances) if ("placedOn" in w) host = w
        }
        wait(50)
    }
    function cleanup() {
        // whatever a failed case left down.
        fingers.cancel(host)
        Quickshell.screens = [Quickshell.screen]
        shell.destroy()
        use(null)
        Quickshell.run = null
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
    function lift(f) { const p = on(f); touch.release(0, host.contentItem, p.x, p.y).commit(); wait(60) }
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

    function osd() { return find(host.contentItem, i => "reserved" in i && "opened" in i) }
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

    function pieces() {
        const glass = find(osd(), i => "byNiri" in i)
        const loader = find(glass, i => String(i.source ?? "").endsWith("NiriGlass.qml"))
        return { glass: glass, niri: loader.item.glass, capture: find(host.contentItem, i => "copyBounds" in i) }
    }
    function test_niri_draws_the_glass() {
        Quickshell.captures = false
        Quickshell.glass = true
        button(0.5)
        verify(host.revealed, "waits for no capture")
        const { glass, niri, capture } = pieces()
        // as a frame has it: between two, some has moved on already.
        let frames = 0
        const check = () => {
            frames++
            verify(!capture.mapped, "never captures")
            compare(glass.count, 0, "not drawn here too")
            compare(niri.values.length, 112)
            fuzzyCompare(niri.values[14], osd().progress, 1e-6)
            compare(niri.width, glass.width)
        }
        const window = host.contentItem.Window.window
        window.frameSwapped.connect(check)
        wait(400)
        window.frameSwapped.disconnect(check)
        verify(frames > 5, frames + " frames")
        fuzzyCompare(osd().progress, 1, 0.01)
        const r = osd().outline.rect
        compare(niri.values.slice(4, 7), [r.width + 36, r.height + 36, 1])
        compare(niri.values.slice(16, 20), [18, 18, r.width, r.height])
        compare(niri.values.slice(36, 40), [12, 12, 12, 12])
        const at = niri.mapToItem(host.contentItem, 0, 0)
        compare([at.x, at.y], [r.x - 18, r.y - 18])

        // it opens, and the glass with it.
        press(0.5)
        rest()
        compare(niri.values[18], osd().outline.rect.width)
        verify(niri.values[18] > r.width)
        lift(0.5)
        tryVerify(() => !host.visible, 4000)
    }
    function test_an_older_niri_doesnt() {
        Quickshell.captures = false
        button(0.5)
        const { glass, niri, capture } = pieces()
        verify(capture.mapped)
        verify(!niri.supported)
        verify(!host.revealed, "waits for a capture")
        compare(glass.count, 1)
        capture.landed = true
        verify(host.revealed)
        rest()
        fuzzyCompare(osd().progress, 1, 0.01)
        compare(glass.rect0, Qt.vector4d(18, 18, osd().outline.rect.width, osd().outline.rect.height))
    }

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
        verify(!host.holdsBar, "hover keeps the OSD open without blocking the bar")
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

    function test_one_showing_can_need_opposite_output_corners() {
        turn("normal", 1280, 800)
        button(0.5)
        const first = osd()
        const capture = find(host.contentItem, i => "copyBounds" in i)
        verify(capture.copyBounds.y < 0 && capture.copyBounds.x + capture.copyBounds.width > 1280)
        turn("180", 1280, 800)
        tryVerify(() => capture.copyBounds.x < 0 && capture.copyBounds.y + capture.copyBounds.height > 800)
        compare(osd(), first)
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

    // ---- who is on it, and for how long.

    function put(id, f, dy) { const p = on(f); touch.press(id, host.contentItem, p.x, p.y + (dy || 0)).commit(); wait(20) }
    function move(id, f, dy) { const p = on(f); touch.move(id, host.contentItem, p.x, p.y + (dy || 0)).commit(); wait(20) }
    function off(id) { touch.release(id, host.contentItem, 10, 10).commit(); wait(20) }
    // the time it stays, cut short: whether it is running at all is the shell's.
    function hurry() { const t = host.data.find(d => "triggeredOnStart" in d && d.interval > 60); if (t) t.interval = 60 }
    // and whole again, for what is done to it next.
    function unhurry() { host.data.find(d => "triggeredOnStart" in d).interval = 2000 }
    function goes(why) { tryVerify(() => { hurry(); return !host.visible }, 1500, why) }
    function stays(why) { for (let i = 0; i < 5; i++) { hurry(); wait(40) } verify(host.visible && !host.closing, why) }

    function test_a_cancelled_touch_lets_go() {
        turn("normal", 1280, 800)
        button(0.5)
        touch = touchEvent(host.contentItem)
        put(0, 0.5)
        for (const f of [0.55, 0.6, 0.65]) move(0, f)
        fingers.cancel(host)
        wait(50)
        compare(osd().held, false)
        compare(audio.volume, 0.5)
        goes("after the cancel")
    }

    function test_a_moving_touch_lets_go() {
        turn("normal", 1280, 800)
        button(0.5)
        touch = touchEvent(host.contentItem)
        put(0, 0.5)
        for (const f of [0.55, 0.6, 0.65]) move(0, f)
        lift(0.65)
        wait(50)
        compare(osd().held, false)
        goes("after the release")
    }

    function test_two_fingers_data() { return [{ tag: "first off first", order: [0, 1] }, { tag: "second off first", order: [1, 0] }] }
    function test_two_fingers(row) {
        turn("normal", 1280, 800)
        button(0.5)
        touch = touchEvent(host.contentItem)
        put(0, 0.4)
        put(1, 0.7)
        stays("under both")
        off(row.order[0])
        stays("under the one left")
        off(row.order[1])
        compare(osd().held, false)
        goes("after both")
    }

    function test_a_second_finger_then_a_cancel() {
        turn("normal", 1280, 800)
        button(0.5)
        touch = touchEvent(host.contentItem)
        put(0, 0.4)
        put(1, 0.7)
        off(0)
        fingers.cancel(host)
        wait(50)
        compare(osd().held, false)
        goes("after the cancel")
    }

    function test_a_mouse_press_opens_it() {
        turn("normal", 1280, 800)
        mouseMove(host.contentItem, 300, 400)
        button(0.5)
        const p = on(0.5)
        mouseMove(host.contentItem, p.x, p.y)
        mouseMove(host.contentItem, p.x + 3, p.y)
        verify(osd().held)
        compare(osd().opened, false)
        mousePress(host.contentItem, p.x + 3, p.y)
        compare(osd().opened, true)
        const q = on(0.8)
        mouseMove(host.contentItem, q.x, q.y)
        mouseRelease(host.contentItem, q.x, q.y)
        wait(60)
        fuzzyCompare(audio.volume, 0.8, 0.06)
        mouseMove(host.contentItem, 300, 400)
        goes("after it left")
    }

    // ---- what a press may set.

    function test_a_drag_is_over_once_it_cant_be_set_data() {
        return [
            { tag: "muted", spoil: () => { audio.muted = true } },
            { tag: "muted and back", spoil: () => { audio.muted = true; audio.muted = false } },
            { tag: "not ready", spoil: () => { Pipewire.defaultAudioSink.ready = false } },
            { tag: "not ready and back", spoil: () => { Pipewire.defaultAudioSink.ready = false; Pipewire.defaultAudioSink.ready = true } },
            { tag: "another sink, same id", spoil: () => use(sinkType.createObject(test)) },
            { tag: "gone", spoil: () => use(null) }
        ]
    }
    function test_a_drag_is_over_once_it_cant_be_set(row) {
        turn("normal", 1280, 800)
        button(0.5)
        const first = Pipewire.defaultAudioSink
        touch = touchEvent(host.contentItem)
        put(0, 0.5)
        move(0, 0.6)
        row.spoil()
        const now = Pipewire.defaultAudioSink
        const was = now ? now.audio.volume : 0
        move(0, 0.7)
        compare(slider().pressed, false)
        move(0, 0.8)
        lift(0.8)
        wait(20)
        compare(first.audio.volume, 0.5)
        if (now) compare(now.audio.volume, was)
        goes("after it")
    }

    function test_no_value_no_number_data() {
        return [
            { tag: "gone", lose: () => use(null) },
            { tag: "not ready", lose: () => { Pipewire.defaultAudioSink.ready = false } }
        ]
    }
    function test_no_value_no_number(row) {
        turn("normal", 1280, 800)
        button(0.5)
        const sink = Pipewire.defaultAudioSink
        const track = slider()
        const p = on(0.8)
        row.lose()
        wait(20)
        touch = touchEvent(host.contentItem)
        touch.press(0, host.contentItem, p.x, p.y).commit()
        wait(50)
        verify(!find(osd(), i => i.visible && /%$/.test(i.text ?? "")), "no percentage")
        verify(!track.visible, "no knob")
        compare(track.pressed, false)
        stays("under a finger all the same")
        unhurry()
        touch.release(0, host.contentItem, p.x, p.y).commit()
        compare(sink.audio.volume, 0.5)
        // back: its own number, and it can be set.
        sink.ready = true
        use(sink)
        wait(50)
        verify(find(osd(), i => i.visible && i.text === "50%"))
        press(0.5)
        drag(0.8)
        lift(0.8)
        fuzzyCompare(audio.volume, 0.8, 0.06)
    }

    function text() { return find(osd(), i => i.visible && /^(–|\d+%)$/.test(i.text ?? ""))?.text ?? "" }

    function test_a_write_that_does_not_take_is_not_shown() {
        turn("normal", 1280, 800)
        button(0.5)
        Pipewire.defaultAudioSink.deaf = true
        press(0.5)
        for (const f of [0.6, 0.7, 0.75]) drag(f)
        lift(0.75)
        wait(540)
        compare(text(), "50%")
        fuzzyCompare(slider().visualValue, 0.5, 0.001)
    }

    // a held volume key: pipewire tells the node, and nobody is asked again. the
    // first channel counts, as wpctl has it, not the average.
    Component {
        id: toldType
        QtObject {
            property int id: 9
            property string name: "told"
            property bool isSink: true
            property bool isStream: false
            property bool ready: true
            property QtObject audio: QtObject { property var volumes: [0.4, 0.8]; readonly property real volume: (volumes[0] + volumes[1]) / 2; property bool muted: false }
        }
    }
    function test_a_told_volume_asks_nobody() {
        turn("normal", 1280, 800)
        let asked = 0
        Quickshell.run = process => { if (process.command[0] === "wpctl") asked++ }
        const sink = toldType.createObject(test)
        use(sink)
        for (let i = 0; i < 20; i++) { sink.audio.volumes = [0.41 + i / 100, 0.8]; wait(5) }
        tryVerify(() => host.visible, 1000)
        tryVerify(() => Math.round(slider().value * 100) === 60, 1000)
        // exact ties, as wpctl prints them: 0.12, 0.38, 0.62.
        for (const [told, shown] of [[0.125, 12], [0.375, 38], [0.625, 62]]) {
            sink.audio.volumes = [told, 0.8]
            tryVerify(() => Math.round(slider().value * 100) === shown, 1000, String(told))
        }
        sink.audio.muted = true
        tryVerify(() => !slider().enabled, 1000)
        compare(asked, 0)
    }

    function test_another_sink_shows_its_own_value() {
        turn("normal", 1280, 800)
        button(0.5)
        touch = touchEvent(host.contentItem)
        put(0, 0.5)
        for (const f of [0.6, 0.7, 0.75]) move(0, f)
        // nothing has told of the write yet.
        Pipewire.defaultAudioSink.deaf = true
        Pipewire.defaultAudioSink.fixed = true
        const p = on(0.75)
        touch.release(0, host.contentItem, p.x, p.y).commit()
        use(sinkType.createObject(test, { id: 8 }))
        verify(text() !== "75%")
        wait(100)
        compare(text(), "40%")
        fuzzyCompare(slider().visualValue, 0.4, 0.001)
        compare(audio.volume, 0.4)
    }

    function test_the_latest_of_two_drags_wins() {
        turn("normal", 1280, 800)
        button(0.3)
        press(0.3)
        for (const f of [0.5, 0.6]) drag(f)
        lift(0.6)
        press(0.6)
        for (const f of [0.7, 0.8]) drag(f)
        lift(0.8)
        fuzzyCompare(audio.volume, 0.8, 0.06)
        wait(700)
        fuzzyCompare(audio.volume, 0.8, 0.06)
        const sound = shell.data.find(d => "displaysPrimary" in d).sound
        compare(sound.pending, null)
        compare(Object.keys(sound.provider.runs).length, 0, "and nothing still reads for the first")
    }

    function test_called_back_mid_leave_it_takes_a_finger_where_it_is() {
        turn("normal", 1280, 800)
        button(0.5)
        press(0.5)
        rest_held()
        fingers.cancel(host)
        tryVerify(() => { hurry(); return host.visible && osd().away > 40 }, 2000)
        shell.showVolumeOsd()
        touch = touchEvent(host.contentItem)
        touch.press(0, host.contentItem, 1144, 20).commit()
        compare(osd().away, 0)
        compare(osd().opened, true)
        verify(slider().pressed, "and it sets what it opens")
        fingers.cancel(host)
        rest()
    }

    function test_out_of_its_window_nothing_is_on_it() {
        turn("normal", 1280, 800)
        button(0.5)
        const o = osd(), home = o.parent, p = on(0.5)
        press(0.5)
        drag(0.6)
        o.parent = null
        touch.release(0, host.contentItem, p.x, p.y).commit()
        wait(30)
        o.parent = home
        compare(o.held, false)
        compare(audio.volume, 0.5)
        goes("after it")
    }

    function test_the_number_is_what_the_release_sets() {
        turn("normal", 1280, 800)
        button(0.3)
        press(0.3)
        for (const f of [0.35, 0.4, 0.45, 0.5, 0.52]) drag(f)
        verify(slider().visualValue !== 0.5, "the knob is beside the tick")
        tryVerify(() => find(osd(), i => i.visible && i.text === "50%"), 500)
        lift(0.52)
        compare(audio.volume, 0.5)
    }

    function test_what_opens_it_also_sets_it_data() {
        return [["normal", 1280, 800], ["90", 800, 1280], ["180", 1280, 800], ["270", 800, 1280], ["", 1280, 800]].map(t => ({ tag: t[0] || "elsewhere", turned: t }))
    }
    function test_what_opens_it_also_sets_it(row) {
        turn(row.turned[0], row.turned[1], row.turned[2])
        // the first and the last pixel of what takes a finger, both ways.
        for (const c of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            button(audio.volume === 0.5 ? 0.45 : 0.5)
            compare(osd().opened, false)
            const h = osd().hit
            const p = Qt.point(h.x + c[0] * (h.width - 1), h.y + c[1] * (h.height - 1))
            touch = touchEvent(host.contentItem)
            touch.press(0, host.contentItem, p.x, p.y).commit()
            compare(osd().opened, true)
            verify(slider().pressed, "at corner " + c)
            fingers.cancel(host)
            host.hide()
        }
    }

    function test_notices_are_as_tall_without_the_bar() {
        turn("normal", 1280, 800)
        shell.barVisible = true
        wait(50)
        notify()
        button(0.5)
        shell.barVisible = false
        wait(100)
        verify(osd(), "still up")
        verify(popups().maxHeight >= 734, "tall as ever, not " + popups().maxHeight)
        verify(osd().reserved.x + osd().reserved.width <= popups().stackX, "its shadow beside them")
        rest()
    }

    function test_one_output_at_a_time_data() { return [{ tag: "by itself", held: false }, { tag: "under a finger", held: true }] }
    function test_one_output_at_a_time(row) {
        turn("normal", 1280, 800)
        const monitor = screenType.createObject(test)
        Quickshell.screens = [Quickshell.screen, monitor]
        wait(50)
        let other = null
        for (const v of shell.data) if ("instances" in v) for (const w of v.instances) if ("placedOn" in w && w.screen.name === "DP-1") other = w
        button(0.5)
        if (row.held) press(0.5)
        shell.data.find(d => "displaysPrimary" in d).displaysPrimary = "DP-1"
        audio.volume = 0.6
        tryVerify(() => other.visible, 500)
        if (row.held) {
            wait(200)
            verify(host.visible && !host.closing, "not under a finger")
            fingers.cancel(host)
        }
        tryVerify(() => !host.visible, 1000)
        verify(other.visible)
        other.hide()
        Quickshell.screens = [Quickshell.screen]
        wait(50)
        rest()
    }

    // ---- any order of it all.

    property int seed: 1
    function dice(n) { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }

    function test_any_order_data() {
        const rows = []
        for (let s = 1; s <= 24; s++) rows.push({ tag: "seed " + s, seed: s * 7919 })
        return rows
    }
    function test_any_order(row) {
        seed = row.seed
        turn("normal", 1280, 800)
        // no mouse in the odd ones: nothing but the fingers can hold it.
        const mice = dice(2) === 0
        mouseMove(host.contentItem, 300, 400)
        const sinks = [Pipewire.defaultAudioSink]
        const set = [0.4]
        const downs = {} // contact → { sink, good }
        let trail = ""
        const down = () => Object.keys(downs).length
        const spoil = () => { for (const k in downs) downs[k].good = false }
        // where it rests: called back mid-leave, the slider is still on its way.
        const spot = f => Qt.point(1144 + (f - 0.5) * 200, 20)
        // mapped but not drawn yet, it takes nothing (OverlayHost.qml osdLoader).
        const usable = () => host.visible && !host.closing && osd() && osd().enabled
        const sink = () => Pipewire.defaultAudioSink
        // what the test sets itself.
        const say = v => { const i = sinks.indexOf(sink()); if (i < 0) return; set[i] = v; sinks[i].audio.volume = v }
        const began = () => ({ sink: sink(), good: !!sink() && sink().ready && !sink().audio.muted })
        // every sink is as it was, but for one a good press just let go of.
        const written = letGo => {
            for (let i = 0; i < sinks.length; i++) {
                const v = sinks[i].audio.volume
                if (v === set[i]) continue
                verify(letGo && letGo.good && letGo.sink === sinks[i] && sinks[i] === sink(), trail + ": wrote " + v + " to " + i)
                set[i] = v
            }
        }
        touch = touchEvent(host.contentItem)
        button(0.41)
        set[0] = 0.41
        for (let n = 0; n < 25; n++) {
            const f = 0.1 + dice(9) / 10
            let letGo = null
            const what = dice(mice ? 14 : 11)
            if (what <= 2) {
                const id = dice(3)
                if (id in downs) { trail += " move" + id; const p = spot(f); touch.move(id, host.contentItem, p.x, p.y).commit() }
                else if (usable()) { trail += " press" + id; const p = spot(f); downs[id] = began(); touch.press(id, host.contentItem, p.x, p.y).commit() }
            } else if (what <= 4) {
                const ids = Object.keys(downs).filter(k => k !== "mouse")
                if (ids.length) { const id = ids[dice(ids.length)]; trail += " lift" + id; const p = spot(f); letGo = downs[id]; delete downs[id]; touch.release(Number(id), host.contentItem, p.x, p.y).commit() }
            } else if (what === 5) {
                trail += " cancel"
                for (const k of Object.keys(downs)) if (k !== "mouse") delete downs[k]
                fingers.cancel(host)
                touch = touchEvent(host.contentItem)
            } else if (what === 6 || what === 7) {
                trail += " key"
                say(0.2 + dice(60) / 100)
                wait(70)
            } else if (what === 8) {
                trail += " mute"
                if (sink()) { sink().audio.muted = !sink().audio.muted; spoil() }
            } else if (what === 9) {
                trail += " sink"
                spoil()
                if (sink() && dice(3) === 0) use(null)
                else { const s = sinkType.createObject(test); sinks.push(s); set.push(s.audio.volume); use(s) }
            } else if (what === 10) {
                trail += " ready"
                if (sink()) { sink().ready = !sink().ready; spoil() }
            } else if (what === 11) {
                trail += " hover"
                const p = spot(f)
                mouseMove(host.contentItem, p.x, p.y + dice(5))
            } else if (what === 12) {
                trail += " away"
                if (!("mouse" in downs)) mouseMove(host.contentItem, 300 + dice(50), 400)
            } else {
                const p = spot(f)
                if ("mouse" in downs) { trail += " mouseup"; letGo = downs.mouse; delete downs.mouse; mouseRelease(host.contentItem, p.x, p.y) }
                else if (usable()) { trail += " mousedown"; downs.mouse = began(); mousePress(host.contentItem, p.x, p.y) }
            }
            // wpctl's time to write it.
            if (letGo) wait(40)
            written(letGo)
            for (let left = dice(3) * 3; left >= 0; left--) { hurry(); wait(20) }
            written(null)
            if (down() > 0) verify(usable(), trail + ": hidden under " + Object.keys(downs))
        }
        for (const k of Object.keys(downs)) {
            trail += " end" + k
            if (k === "mouse") mouseRelease(host.contentItem, 300, 400)
            else touch.release(Number(k), host.contentItem, 10, 10).commit()
        }
        if (mice) mouseMove(host.contentItem, 310, 410)
        wait(20)
        verify(!host.visible || !osd() || !osd().held, trail + ": held by nothing")
        goes(trail + ": stayed")
        rest()
    }
}
