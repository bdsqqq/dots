// what only more than one of them does at once: the bar over a stack of cards,
// the launcher from the bar's icon out of one, the volume OSD against both, a
// card's guest under another card. the real shell.qml (./ShellCase.qml).
// ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Services.Pipewire
import "design" as Design
import "verticals" as Shell
import "verticals/Logic.js" as Verticals

ShellCase {
    id: test
    name: "together"

    function cards() { return panel().cards.layers }
    function page() { return find(panel().contentItem, i => "crossed" in i) }
    // a card's top on the output.
    function topOf(card) { return card.mapToItem(null, 0, card.cardRect.y).y }
    // the sound card, `views` over it.
    function stacked(views) {
        ipc("control-center", "open")
        rest()
        panel().openDetail("sound", "sound")
        rest()
        for (const view of views) { panel().push(view); rest() }
        compare(cards().length, views.length + 1)
    }
    readonly property var icon: ({ x: 20, y: 16 })

    function cleanup() {
        Quickshell.screen.height = 800
        shell.destroy()
        windows = []
        wait(30)
        compare(Design.Motion.active, 0)
    }

    // ── the bar and a stack
    function test_a_stack_clears_the_bar() {
        ipc("bar", "show")
        rest()
        stacked(["mic"])
        const [over, base] = cards()
        verify(topOf(base) >= 40 && topOf(over) > topOf(base))
        verify(!page().crossed, "at rest nothing is under it")
        const was = topOf(over), below = topOf(base)
        const f = finger(1, 1070, was + 20)
        compare(f.on, "control-center")
        f.to(1070, 20, 16)
        wait(300)
        verify(topOf(over) < was - 8 && topOf(over) >= was - 20, "a little way after the finger: " + topOf(over))
        verify(!page().crossed, "never as far as the bar")
        compare(topOf(base), below, "only the top one")
        f.to(1070, was + 20, 16).up()
        rest()
        fuzzyCompare(topOf(over), was, 0.01)
    }
    // one that rests right below the bar still reaches under it, by a drag: on
    // the panel's first row, or any too tall for a low output. one stacked on
    // another can't: it rests 8px further down, and gives 13 at most.
    function test_a_card_goes_under_the_bar_data() { return [{ tag: "first row", low: false }, { tag: "low output", low: true }] }
    function test_a_card_goes_under_the_bar(d) {
        if (d.low) {
            Quickshell.screen.height = 360
            const p = panel()
            p.height = Qt.binding(() => 360 - (p.margins.top || 0))
        }
        ipc("bar", "show")
        rest()
        if (d.low) stacked([])
        else { open("controls"); panel().openGroup(); rest() }
        const over = cards()[0], was = topOf(over)
        compare(was, 40, "clear of it")
        verify(!page().crossed, "at rest nothing is under it")
        const f = finger(1, 1070, was + 20)
        compare(f.on, "control-center")
        f.to(1070, 25, 12)
        wait(300)
        const at = topOf(over)
        f.to(1070, 6, 8)
        wait(300)
        verify(topOf(over) < at && at < was, "after the finger, all the way")
        verify(topOf(over) < 32, "under the strip: " + topOf(over))
        verify(page().crossed)
        // what draws it reaches where it is.
        const glass = find(over, i => "optical" in i && "gridOrigin" in i)
        verify(glass.mapToItem(null, 0, 0).y <= 0, "the glass is not cut at the strip's lower edge")
        f.to(1070, was + 20, 16).up()
        rest()
        verify(!page().crossed)
        fuzzyCompare(topOf(over), was, 0.01)
    }
    function test_the_bar_comes_or_goes_under_a_dragged_card_data() { return [{ tag: "shows", first: false }, { tag: "hides", first: true }] }
    function test_the_bar_comes_or_goes_under_a_dragged_card(d) {
        if (d.first) { ipc("bar", "show"); rest() }
        stacked(["mic"])
        const over = cards()[0], base = cards()[1]
        const was = topOf(over)
        const f = finger(1, 1070, was + 20)
        f.to(1070, was + 70)
        wait(300)
        const at = topOf(over), floor = topOf(base)
        verify(at > was)
        ipc("bar", "toggle")
        for (let i = 0; i < 30; i++) {
            wait(16)
            fuzzyCompare(topOf(over), at, 0.01, "it stays with the finger")
            fuzzyCompare(topOf(base), floor, 0.01)
        }
        f.up()
        rest()
        compare(cards().length, 2)
        // each where it fits now, the lower one's title in view.
        fuzzyCompare(over.mapToItem(null, 0, 0).y, d.first ? 0 : 32, 0.01, "then they clear the bar")
        fuzzyCompare(topOf(over), over.mapToItem(null, 0, over.target.y).y, 0.01)
        verify(topOf(over) - topOf(base) >= 48)
    }
    function test_a_press_before_the_bar_moves() {
        stacked(["mic"])
        const over = cards()[0], was = topOf(over)
        const f = finger(1, 1070, was + 20)
        ipc("bar", "show")
        wait(120)
        f.to(1070, was + 70)
        wait(300)
        const travel = topOf(over) - was
        const g = finger(2, 1080, was + 75)
        f.up()
        wait(300)
        const inset = over.mapToItem(null, 0, 0).y
        g.up()
        rest()
        verify(travel > 0 && travel <= 50, "moved " + travel + " for 50px")
        compare(inset, 0, "one still down")
        compare(over.mapToItem(null, 0, 0).y, 32)
    }
    function test_back_before_the_next_member_opens_data() { return [{ tag: "back" }, { tag: "outside" }] }
    function test_back_before_the_next_member_opens(d) {
        open("controls")
        panel().openGroup()
        rest()
        ipc("controls", "detail", "wifi")
        rest()
        ipc("controls", "detail", "bluetooth")
        compare(panel().cards.next, "bluetooth")
        if (d.tag === "back") panel().goBack()
        else tap(300, 500)
        rest()
        compare(panel().topView, "group")
        compare(cards().length, 1)
    }
    function test_bare_bar_press_before_a_detail() {
        ipc("bar", "show")
        open("controls")
        const f = finger(1, 300, 16)
        compare(f.on, "bar")
        ipc("controls", "detail", "wifi")
        f.up()
        rest()
        compare(panel().topView, "wifi")
        tap(300, 16)
        rest()
        compare(panel().topView, "")
    }
    // the panel's own place, with a card out, is what a finger lands on.
    function test_a_tap_beside_a_stack_under_the_bar() {
        ipc("bar", "show")
        rest()
        stacked(["mic"])
        tap(1070, 790)
        rest()
        compare(cards().length, 1)
        verify(shell.controlCenterOpen)
        tap(300, 500)
        rest()
        verify(!panel().expansionLayer.active && shell.controlCenterOpen)
        tap(300, 500)
        rest()
        verify(!shell.controlCenterOpen)
    }

    // ── the launcher out of a stack
    function test_the_launcher_from_its_icon_over_a_stack() {
        ipc("bar", "show")
        rest()
        const barHold = "battery " + host("bar").batteryKey
        compare(registry.held, [barHold])
        stacked(["mic", "wifi"])
        verify(registry.held.length > 1, "the panel holds its own providers")
        tap(icon.x, icon.y)
        verify(shell.surfaces.wanted === "launcher")
        rest()
        const launcher = host("launcher")
        verify(shell.launcherOpen && launcher.visible && !panel().visible)
        verify(launcher.trigger !== null, "out of its icon")
        compare(cards().length, 1, "no card is left")
        compare(registry.held, [barHold], "only the bar's original battery hold remains")
        ipc("control-center", "open")
        rest()
        verify(!panel().expansionLayer.active, "nor comes back")
        verify(!launcher.visible)
    }
    function test_the_launcher_while_a_card_is_dragged() {
        ipc("bar", "show")
        rest()
        stacked(["mic"])
        const f = finger(1, 1070, topOf(cards()[0]) + 20).to(1070, 200)
        ipc("launcher", "open")
        rest()
        f.up()
        rest()
        verify(shell.launcherOpen && !panel().visible)
        compare(cards().length, 1)
    }

    // ── a guest
    function test_a_guest_asked_for_under_a_stack() {
        stacked(["wifi"])
        panel().openDetail("mic", "sound")
        rest()
        compare(cards().length, 1, "the one over its host goes")
        compare(panel().topView, "sound")
        verify(panel().expansionLayer.shown)
        compare(panel().asked.id, "mic")
        const guest = () => find(panel().expansionLayer, i => i.hosted === true && i.vertical === "mic")
        verify(guest(), "it is in its host's card")
        // and as a card of its own over that: two of them, each its own hold.
        panel().push("mic")
        rest()
        const own = find(cards()[0].body, i => i.vertical === "mic")
        verify(own && own !== guest())
        verify(own.holdKey !== guest().holdKey)
        panel().goBack()
        rest()
        verify(guest() && panel().topView === "sound")
    }
    function test_night_under_a_displays_page() {
        ipc("control-center", "open")
        rest()
        panel().openDetail("displays", "display")
        rest()
        panel().push("displays:eDP-1")
        rest()
        ipc("controls", "detail", "night")
        rest()
        compare(cards().length, 1)
        compare(panel().topView, "displays")
        verify(find(panel().expansionLayer, i => i.hosted === true && i.vertical === "night"))
    }

    // a refused tap says so in the line that is there.
    function test_a_refused_radio_says_so() {
        open("controls")
        registry.refusal = "busy"
        const said = text => find(panel().contentItem, i => i.text === text && i.visible)
        find(panel().contentItem, i => i.label === "bluetooth" && "offSymbol" in i).toggled(false)
        verify(said("bluetooth busy"))
        panel().gridNote = null
        verify(!said("bluetooth busy"))
        panel().openGroup()
        rest()
        find(panel().expansionLayer, i => i.label === "wifi" && "offSymbol" in i).toggled(false)
        verify(find(panel().expansionLayer, i => i.text === "busy" && i.visible))
    }

    // ── the volume
    Component {
        id: sinkType
        QtObject {
            property int id: 7
            property string name: "sink"
            property string description: name
            property bool isSink: true
            property bool isStream: false
            property bool ready: true
            // takes no write.
            property bool deaf: false
            property QtObject audio: QtObject { property real volume: 0.4; property bool muted: false }
        }
    }
    Component { id: soundType; Shell.Sound {} }
    Component { id: laterType; Timer { interval: 8; running: true } }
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
            const heard = sink && !sink.deaf
            if (heard && cmd[1] === "set-volume") sink.audio.volume = Number(cmd[3])
            if (heard && cmd[1] === "set-mute") sink.audio.muted = cmd[3] === "1"
            if (process.stdout) {
                process.stdout.text = sink ? "Volume: " + sink.audio.volume.toFixed(2) + (sink.audio.muted ? " [MUTED]" : "") + "\n" : ""
                process.stdout.streamFinished()
            }
            process.exited(0, 0)
            process.running = false
        })
    }
    property var sinks: []
    function pipewire() {
        Quickshell.run = wpctl
        sinks = [sinkType.createObject(test), sinkType.createObject(test, { id: 8, name: "other" })]
        sinks[1].audio.volume = 0.9
        Pipewire.nodes.values = sinks
        Pipewire.defaultAudioSink = sinks[0]
        registry.sound = soundType.createObject(shell)
        wait(300)
    }
    function osdHost() { return windows.find(e => "placedOn" in e.w).w }
    function osd() { return find(osdHost().contentItem, i => "reserved" in i && "opened" in i) }
    function osdSlider() { return find(osd(), i => "tickSnapShare" in i) }
    function soundCard() { return find(panel().contentItem, i => i.title === "sound" && "symbolValue" in i) }
    function button(volume) { Pipewire.defaultAudioSink.audio.volume = volume; tryVerify(() => osdHost().visible, 1000); wait(100) }
    function osdGone() { tryVerify(() => !osdHost().visible, 4000); rest() }

    function test_the_bar_waits_for_a_drag_at_the_buttons() {
        pipewire()
        registry.states = Object.assign({}, registry.states, { displays: { outputs: [{ name: "eDP-1", builtin: true, enabled: true, transform: "normal" }] } })
        button(0.5)
        const f = finger(1, 1144, 20)
        compare(f.on, "overlay-host")
        f.to(1170, 20)
        ipc("bar", "show")
        wait(300)
        const held = !host("bar").visible && at(1144, 20) === "overlay-host" && osdSlider().pressed
        f.to(1210, 20).up()
        verify(held, "the slider stays on top until release")
        tryVerify(() => sinks[0].audio.volume > 0.7)
        tryVerify(() => at(1144, 20) === "bar" && at(1144, 60) === "overlay-host")
        Quickshell.run = null
    }
    function test_no_hit_before_the_first_frame() {
        pipewire()
        Quickshell.captures = false
        ipc("volume", "showOsd")
        wait(50)
        const s = osdSlider(), p = s.mapToItem(null, s.width * 0.8, s.height / 2)
        Quickshell.captures = true
        compare(s.opacity, 0)
        verify(at(p.x, p.y) !== "overlay-host", "the invisible slider has no input region")
        tap(p.x, p.y)
        compare(registry.calls.length, 0)
        tryVerify(() => s.opacity > 0)
        tap(p.x, p.y)
        compare(registry.calls.length, 1)
        Quickshell.run = null
    }
    function test_the_osd_replaces_both_card_drags() {
        pipewire()
        open("controls")
        sinks[0].deaf = true
        for (const percent of [20, 30]) panel().setVolume({ op: "setVolume", input: { id: registry.stateOf("sound").current, percent } })
        ipc("control-center", "close")
        rest()
        sinks[0].deaf = false
        ipc("volume", "showOsd")
        tryVerify(() => osdSlider().opacity > 0)
        verify(registry.pendingFor("sound") !== null)
        const s = osdSlider(), p = s.mapToItem(null, s.width * 0.5, s.height / 2)
        finger(1, p.x, p.y).to(p.x + s.width * 0.3, p.y).up()
        tryVerify(() => sinks[0].audio.volume > 0.7)
        tryVerify(() => !registry.pendingFor("sound"))
        wait(350)
        verify(sinks[0].audio.volume > 0.7, "no older release came back")
        Quickshell.run = null
    }
    // muted at 100%, then "volume 10" (the launcher's): never heard at 100%.
    function test_a_level_to_be_heard_comes_before_the_unmute() {
        pipewire()
        sinks[0].audio.volume = 1
        sinks[0].audio.muted = true
        tryVerify(() => registry.stateOf("sound").muted, 1000)
        const seen = []
        sinks[0].audio.mutedChanged.connect(() => seen.push([sinks[0].audio.muted, sinks[0].audio.volume]))
        verify(registry.invoke("sound", "setVolume", { percent: 10, unmute: true }).accepted)
        tryVerify(() => registry.pendingFor("sound") === null, 2000)
        compare(seen, [[false, 0.1]])
        // a level that isn't taken leaves it muted.
        sinks[0].audio.muted = true
        tryVerify(() => registry.stateOf("sound").muted, 1000)
        const ran = []
        Quickshell.run = p => { ran.push(p.command.slice(1, 2).join()); if (p.command[1] === "set-volume") Qt.callLater(() => { p.exited(1, 0); p.running = false }); else wpctl(p) }
        registry.invoke("sound", "setVolume", { percent: 90, unmute: true })
        tryVerify(() => registry.pendingFor("sound") === null, 5000)
        verify(ran.indexOf("set-mute") < 0 && sinks[0].audio.muted, ran.join())
        Quickshell.run = null
    }
    function test_a_mute_right_after_a_drag() {
        pipewire()
        const ran = []
        Quickshell.run = p => { if (p.command[1] !== "get-volume") ran.push(p.command.slice(1).join(" ")); wpctl(p) }
        registry.invoke("sound", "setVolume", { percent: 30 })
        verify(registry.invoke("sound", "setMuted", true).accepted)
        compare(ran, ["set-volume 7 0.30"], "the volume's writer goes on alone")
        tryVerify(() => registry.stateOf("sound").muted && registry.pendingFor("sound") === null, 2000)
        compare(ran, ["set-volume 7 0.30", "set-mute 7 1"])
        compare(sinks[0].audio.volume, 0.3)
        Quickshell.run = null
    }
    function test_a_late_read_of_a_recycled_sink() {
        pipewire()
        let reader = null
        Quickshell.run = p => { if (p.command[1] === "get-volume") reader = p }
        sinks[0].audio.volume = 0.6
        verify(reader !== null)
        const other = sinkType.createObject(test)
        Pipewire.nodes.values = [other]
        Pipewire.defaultAudioSink = other
        reader.stdout.text = "Volume: 0.60 [MUTED]"
        reader.stdout.streamFinished()
        reader.exited(0, 0)
        reader.running = false
        verify(!registry.stateOf("sound").bound, "the old reading is not this sink's")
        Quickshell.run = null
    }
    function test_a_failed_refresh_data() { return [{ tag: "empty", code: 0, line: "" }, { tag: "failed", code: 1, line: "Volume: 0.65" }] }
    function test_a_failed_refresh(d) {
        pipewire()
        verify(registry.stateOf("sound").bound)
        let reader = null
        Quickshell.run = p => { if (p.command[1] === "get-volume") reader = p }
        sinks[0].audio.volume = 0.6
        reader.stdout.text = d.line
        reader.stdout.streamFinished()
        reader.exited(d.code, 0)
        reader.running = false
        verify(!registry.stateOf("sound").bound)
        Quickshell.run = wpctl
        tryVerify(() => registry.stateOf("sound").bound, 1500)
        compare(registry.stateOf("sound").volume, 60)
        Quickshell.run = null
    }
    function test_a_refresh_slower_than_the_buttons() {
        pipewire()
        let reader = null
        Quickshell.run = p => { if (p.command[1] === "get-volume") reader = p }
        sinks[0].audio.volume = 0.6
        sinks[0].audio.volume = 0.7
        reader.stdout.text = "Volume: 0.60"
        reader.stdout.streamFinished()
        reader.exited(0, 0)
        reader.running = false
        compare(registry.stateOf("sound").volume, 60, "show progress before the next read")
        Quickshell.run = wpctl
        tryVerify(() => registry.stateOf("sound").volume === 70, 1000)
        Quickshell.run = null
    }
    function test_failed_refreshes_stop() {
        pipewire()
        let reads = 0
        Quickshell.run = p => {
            if (p.command[1] !== "get-volume") return
            reads++
            Qt.callLater(() => { p.exited(1, 0); p.running = false })
        }
        sinks[0].audio.volume = 0.6
        tryVerify(() => reads === 10, 4000)
        wait(500)
        compare(reads, 10)
        verify(!registry.stateOf("sound").bound)
        Quickshell.run = wpctl
        sinks[0].audio.volume = 0.7
        tryVerify(() => registry.stateOf("sound").volume === 70, 1000)
        Quickshell.run = null
    }
    function test_an_amplified_volume() {
        pipewire()
        open("controls")
        sinks[0].audio.volume = 1.32
        tryCompare(soundCard(), "level", 1)
        verify(find(soundCard(), i => i.text === "132%"))
        Quickshell.run = null
    }
    function test_the_osd_and_the_sound_card_agree() {
        pipewire()
        button(0.5)
        const s = osdSlider(), y = s.mapToItem(null, 0, s.height / 2).y
        const x = f => s.mapToItem(null, s.width * f, 0).x
        const f = finger(1, x(0.5), y)
        f.to(x(0.8), y).up()
        wait(100)
        const set = sinks[0].audio.volume
        fuzzyCompare(set, 0.8, 0.06)
        // the panel takes the screen from it, with what it set.
        ipc("control-center", "open")
        verify(!osdHost().visible)
        rest()
        fuzzyCompare(soundCard().level, set, 0.011)
        // the card's own change stands alone: no OSD over the panel, nor after it.
        panel().setVolume({ op: "setVolume", input: { id: registry.stateOf("sound").current, percent: 30 } })
        tryVerify(() => Math.abs(sinks[0].audio.volume - 0.3) < 0.001, 1000)
        wait(300)
        fuzzyCompare(soundCard().level, 0.3, 0.011)
        verify(!osdHost().visible)
        panel().gridInvoke("sound", "setMuted", true)
        tryVerify(() => sinks[0].audio.muted && soundCard().muted, 1000)
        wait(300)
        ipc("control-center", "close")
        rest()
        wait(300)
        verify(!osdHost().visible, "not replayed")
        button(0.35)
        verify(!osdSlider().enabled, "muted there too")
        osdGone()
        // another sink from the card.
        ipc("control-center", "open")
        rest()
        Pipewire.defaultAudioSink = sinks[1]
        wait(300)
        fuzzyCompare(soundCard().level, 0.9, 0.011)
        verify(!soundCard().muted)
        ipc("control-center", "close")
        rest()
        button(0.85)
        verify(osdSlider().enabled)
        fuzzyCompare(osdSlider().value > 1 ? osdSlider().value / 100 : osdSlider().value, 0.85, 0.02)
        osdGone()
        Quickshell.run = null
    }
    function soundSwitch() { return find(soundCard(), i => "holdEnabled" in i && "checked" in i) }
    // unread, neither says on or off, nor takes anything.
    function test_a_sink_not_read_yet() {
        pipewire()
        sinks[0].ready = false
        ipc("control-center", "open")
        rest()
        verify(!soundCard().bound && soundSwitch().disabled && !soundSwitch().checked)
        compare(Verticals.sound.toggle(registry.stateOf("sound")), null, "nor its card's switch")
        ipc("control-center", "close")
        rest()
        ipc("volume", "showOsd")
        tryVerify(() => osdHost().visible)
        verify(!osdSlider().enabled)
        sinks[0].ready = true
        tryVerify(() => osdSlider().enabled, 1000)
        osdGone()
        ipc("control-center", "open")
        rest()
        verify(soundCard().bound && !soundSwitch().disabled && soundSwitch().checked)
        verify(Verticals.sound.toggle(registry.stateOf("sound")).on)
        Quickshell.run = null
    }
    // a mute that never takes: both go on saying what is, and a drag after it writes.
    function test_an_unconfirmed_mute() {
        pipewire()
        sinks[0].deaf = true
        ipc("control-center", "open")
        rest()
        panel().gridInvoke("sound", "setMuted", true)
        verify(registry.pendingFor("sound") !== null)
        verify(soundSwitch().disabled && soundSwitch().checked, "waiting, still on")
        ipc("control-center", "close")
        rest()
        ipc("volume", "showOsd")
        tryVerify(() => osdHost().visible)
        wait(100)
        verify(registry.pendingFor("sound") !== null)
        verify(!osdSlider().enabled, "no drag that would be dropped as busy")
        tryVerify(() => registry.pendingFor("sound") === null, 5000)
        verify(!registry.stateOf("sound").muted)
        sinks[0].deaf = false
        osdGone()
        button(0.5)
        const s = osdSlider(), y = s.mapToItem(null, 0, s.height / 2).y
        finger(1, s.mapToItem(null, s.width * 0.5, 0).x, y).to(s.mapToItem(null, s.width * 0.8, 0).x, y).up()
        tryVerify(() => sinks[0].audio.volume > 0.7, 1000)
        verify(!sinks[0].audio.muted)
        osdGone()
        Quickshell.run = null
    }
    function test_a_volume_change_over_a_stack() {
        pipewire()
        ipc("bar", "show")
        rest()
        stacked(["mic"])
        const was = topOf(cards()[0])
        sinks[0].audio.volume = 0.7
        for (let i = 0; i < 20; i++) { wait(16); verify(!osdHost().visible, "an owner has the screen") }
        compare(topOf(cards()[0]), was)
        compare(cards().length, 2)
        fuzzyCompare(soundCard().level, 0.7, 0.011)
        ipc("control-center", "close")
        rest()
        wait(300)
        verify(!osdHost().visible)
        Quickshell.run = null
    }
    function test_the_osd_beside_the_droplet() {
        pipewire()
        button(0.5)
        // the pull that brings the launcher takes the OSD's place.
        const f = finger(1, 640, 4)
        verify(f.on.indexOf("edge") === 0, f.on)
        f.to(640, 120)
        verify(!osdHost().visible, "the droplet has the screen")
        sinks[0].audio.volume = 0.6
        wait(300)
        verify(!osdHost().visible, "nor over it")
        f.to(640, 200).up()
        rest()
        verify(shell.launcherOpen)
        ipc("launcher", "close")
        rest()
        button(0.65)
        osdGone()
        Quickshell.run = null
    }
}
