// what passes under the bar, and the launcher from the bar's icon, in the real
// shell.qml (./ShellCase.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import "design" as Design
import "primitives/FrameLogic.js" as Logic

ShellCase {
    id: test
    name: "bar"

    function bar() { return host("bar") }
    function launcher() { return host("launcher") }
    function page() { return find(panel().contentItem, i => "crossed" in i) }
    function pass() { return find(bar().contentItem, i => "topBlurMax" in i) }
    function above(a, b) {
        const order = name => windows.find(e => e.name === name).order
        return order(a) > order(b)
    }
    // where the launcher's outline is on the output.
    function look() {
        const l = launcher(), stack = l.contentItem.children.find(i => "seam" in i), c = l.card
        return { x: stack.x + c.x, y: stack.y + c.y, width: c.width, height: c.height }
    }
    readonly property var icon: ({ x: 20, y: 16 })
    function tapIcon() { tap(icon.x, icon.y) }
    function hung(what) {
        const at = look()
        compare(at.x, 8, what)
        compare(at.y, 40, what)
    }
    function centred(what) {
        const at = look()
        compare(at.x, (Quickshell.screen.width - at.width) / 2, what)
        verify(at.y > 100, what)
    }
    function cleanup() {
        Quickshell.screen.width = 1280
        Quickshell.screen.height = 800
        shell.destroy()
        windows = []
        wait(30)
        compare(Design.Motion.active, 0)
    }

    // ── under the bar
    function test_a_panel_over_the_bar_fades_out() {
        ipc("bar", "show")
        rest()
        const f = finger(0, 1100, 4).to(1100, 200)
        wait(300)
        verify(above("control-center", "bar"))
        compare(place(panel()).y, 32 - Logic.barUnder / 2, "its window reaches under the strip")
        verify(page().layer.enabled, "held under it")
        compare(bar().give, 0, "the bar stays as it is")
        f.to(1100, 500).up()
        rest()
        verify(!page().layer.enabled, "at rest nothing is under it")
        compare(find(panel().contentItem, i => "contentY" in i).mapToItem(null, 0, 0).y + place(panel()).y, 32, "and it is where it was")
        ipc("control-center", "close")
        wait(60)
        verify(page().layer.enabled, "on its way back too")
        rest()
        ipc("bar", "hide")
        rest()
        ipc("control-center", "open")
        for (let i = 0; i < 20; i++) { verify(!page().layer.enabled, "no bar, nothing to fade under"); wait(8) }
    }
    function test_what_takes_the_points_it_fades_over() {
        ipc("bar", "show")
        open("controls")
        for (let y = 25; y < 32; y++) compare(at(1000, y), "bar")
        compare(at(1000, 33), "control-center")
        ipc("bar", "hide")
        compare(at(1000, 28), "control-center")
    }
    function test_the_bar_over_a_panel_gives_way_data() {
        return [{ tag: "controls", owner: "controls", name: "control-center", ipc: "control-center" }, { tag: "launcher", owner: "launcher", name: "launcher", ipc: "launcher" }]
    }
    function test_the_bar_over_a_panel_gives_way(d) {
        open(d.owner)
        ipc("bar", "show")
        for (let i = 0; i < 40 && bar().slide.active; i++) { if (bar().mapped) compare(bar().give, 1, "from its first frame"); wait(8) }
        rest()
        verify(above("bar", d.name))
        compare(pass().under.x, 24)
        compare(pass().under.y, 16)
        ipc(d.ipc, "close")
        rest()
        tryCompare(test.bar(), "give", 0, 500)
        compare(pass().under.y, 0, "the plain bar again")
        // the next one maps over it.
        open(d.owner)
        verify(above(d.name, "bar"))
        compare(bar().give, 0)
    }
    function test_the_bar_over_a_notice_gives_way() {
        send()
        rest()
        ipc("bar", "show")
        rest()
        compare(bar().give, 1)
    }

    // ── the launcher from its icon
    function test_from_the_icon_and_back() {
        ipc("bar", "show")
        rest()
        tapIcon()
        compare(Quickshell.launched.length, 0, "no process for it")
        verify(shell.launcherOpen)
        tryVerify(() => launcher().slide.position > 0, 500)
        let last = look(), over = 0
        verify(last.x === 8 && last.y >= 4 && last.y < 16 && last.width < 200, "out of the icon: " + JSON.stringify(last))
        while (launcher().slide.active) {
            const at = look()
            compare(at.x, 8)
            over = Math.max(over, at.width)
            wait(4)
        }
        verify(over > 460, "a spring: " + over)
        rest()
        hung("at rest")
        sweep({ bar: true, full: false, owner: "launcher", prompt: null, notices: [] }, "hung")
        // on it, and beside it.
        tap(200, 64)
        verify(shell.launcherOpen, "its header")
        tapIcon()
        compare(shell.surfaces.wanted, "none", "the second tap")
        while (launcher().visible) { last = look(); wait(2) }
        verify(last.width < 60 && last.y < 8, "into the icon: " + JSON.stringify(last))
        tapIcon()
        rest()
        tap(640, 400)
        compare(shell.surfaces.wanted, "none", "outside")
    }
    function test_other_ways_in_keep_their_place() {
        ipc("bar", "show")
        rest()
        tapIcon()
        rest()
        tapIcon()
        rest()
        open("launcher")
        centred("by key, after the icon")
        tapIcon()
        verify(!shell.launcherOpen, "the icon closes that one too")
        centred("in place")
        rest()
        finger(0, 640, 4).to(640, 150).up()
        rest()
        centred("the drop")
        ipc("launcher", "close")
        rest()
        ipc("launcher", "toggle")
        rest()
        centred("the toggle")
    }
    function test_it_is_remembered() {
        ipc("bar", "show")
        rest()
        tapIcon()
        rest()
        // turned around by a key, and by the icon.
        for (const back of [() => ipc("launcher", "open"), tapIcon]) {
            tapIcon()
            wait(90)
            const was = look()
            verify(was.width < 460 && launcher().visible)
            back()
            verify(Math.abs(look().width - was.width) < 60 && look().x === 8, "no jump")
            rest()
            hung("turned around")
        }
        // the bar goes meanwhile.
        ipc("bar", "hide")
        rest()
        hung("without the bar")
        ipc("launcher", "close")
        let last
        while (launcher().visible) { last = look(); wait(2) }
        verify(last.x === 8 && last.width < 60 && last.y < 8, "to where the icon was")
        // centred and leaving, it is that one still.
        ipc("bar", "show")
        open("launcher")
        ipc("launcher", "close")
        wait(60)
        tapIcon()
        rest()
        verify(shell.launcherOpen)
        centred("the one from the key")
    }
    function test_a_pull_catches_it_leaving() {
        ipc("bar", "show")
        rest()
        tapIcon()
        rest()
        tapIcon()
        wait(60)
        const was = look()
        const f = finger(0, 640, 4).to(640, 20, 2)
        verify(Math.abs(look().width - was.width) < 150, "from what is left: " + was.width + " to " + look().width)
        f.to(640, 150).up()
        rest()
        verify(shell.launcherOpen)
        hung("the same launcher")
    }
    function test_inside_the_screen_data() {
        return [{ tag: "landscape", width: 1280, height: 800 }, { tag: "portrait", width: 800, height: 1280 }, { tag: "narrow", width: 480, height: 640 }, { tag: "low", width: 640, height: 400 }]
    }
    function test_inside_the_screen(d) {
        ipc("bar", "show")
        rest()
        tapIcon()
        rest()
        // the screen turns while it is open.
        Quickshell.screen.width = d.width
        Quickshell.screen.height = d.height
        const l = launcher()
        for (const query of ["", "zzzzqqqq", "a"]) {
            l.query = query
            wait(20)
            hung(query)
            const at = look()
            verify(at.x + at.width <= d.width - 8 && at.y + at.height <= d.height - 8, d.tag + " " + query + ": " + JSON.stringify(at))
        }
    }
}
