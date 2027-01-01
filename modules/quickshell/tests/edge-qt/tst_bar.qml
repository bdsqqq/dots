// what passes under the bar, and the launcher from the bar's icon, in the real
// shell.qml (./ShellCase.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import Quickshell.Networking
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
        const l = launcher(), stack = l.contentItem.children.find(i => "maxHeight" in i), c = l.card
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
    // a drop pulled off here stays around it: neither the icon's place nor the middle.
    readonly property int pulledAt: 700
    function pull() { finger(0, pulledAt, 4).to(pulledAt, 150).up() }
    function around(what) {
        const at = look()
        compare(at.x + at.width / 2, pulledAt, what)
        compare(at.y, 54, what)
    }
    function cleanup() {
        Quickshell.screen.width = 1280
        Quickshell.screen.height = 800
        Quickshell.blurs = false
        Quickshell.screen.name = "eDP-1"
        Quickshell.screens = [Quickshell.screen]
        shell.destroy()
        windows = []
        wait(30)
        compare(Design.Motion.active, 0)
    }

    function test_edge_capture_bounds() {
        const top = find(bar().contentItem, i => "mipmap" in i)
        const side = find(host("notification-center").contentItem, i => "mipmap" in i)
        for (const [w, h] of [[1280, 800], [800, 1280]]) {
            for (const item of [top, side]) {
                item.width = w
                item.height = h
                item.pixelRatio = 1.5
            }
            compare(top.region, Qt.rect(0, 0, w, 85))
            compare(Math.round(top.region.height * top.pixelRatio), 128)
            verify(top.compact)
            compare(side.region, Qt.rect(w - 548, 0, 548, h))
            verify(side.compact)
        }
        top.height = 802
        compare(top.region.width, 0, "odd mip: capture the full output")
        side.pixelRatio = 1.25
        compare(side.region.width, 552)
        top.width = 1536
        top.height = 960
        top.pixelRatio = 1.25
        compare(top.region.height, 102)
        compare(Math.round(top.region.height * top.pixelRatio), 128)
        side.pixelRatio = 1.3
        compare(side.region.width, 0, "don't round a fractional crop origin")
    }

    function test_only_the_bare_middle_previews() {
        for (const shown of [false, true]) {
            if (shown) { ipc("bar", "show"); rest() }
            for (const x of [180, 1030]) {
                const f = finger(0, x, 4)
                wait(260)
                f.to(x, 15, 1)
                wait(40)
                verify(!launcher().visible && !shell.controlCenterOpen && !bar().following)
                compare(bar().mapped, shown)
                f.up()
            }
        }
        const spaces = find(bar().contentItem, i => i.objectName === "workspaces")
        // on a narrow output both the workspaces and clock reach the middle.
        Quickshell.screen.width = 480
        bar().width = 480
        wait(50)
        for (const x of [130, 350, icon.x]) {
            const f = finger(1, x, 16)
            wait(260)
            verify(!launcher().visible && !shell.controlCenterOpen)
            f.up()
            if (x === 130) compare(spaces.taps, 1)
            else if (x === 350) {
                verify(shell.controlCenterOpen)
                ipc("control-center", "close")
                rest()
            } else verify(shell.launcherOpen && launcher().trigger !== null)
        }
    }
    function test_upward_start_keeps_the_bar_drag() {
        ipc("bar", "show")
        rest()
        const f = finger(0, 640, 28).to(640, 25, 1)
        wait(260)
        verify(!launcher().visible)
        f.to(640, 2).up()
        verify(!shell.barVisible)
    }
    function test_leaving_bar_cancels_the_preview() {
        for (const delay of [50, 300]) {
            ipc("bar", "show")
            rest()
            const f = finger(0, 640, 16)
            wait(delay)
            compare(launcher().visible, delay > 200)
            ipc("bar", "hide")
            wait(250)
            f.up()
            rest()
            verify(!launcher().visible && !shell.launcherOpen)
        }
    }

    // ── under the bar
    function test_the_grid_only_copies_its_column() {
        open("controls")
        const capture = find(panel().contentItem, i => "glassColumn" in i)
        compare(capture.copyBounds.width, 500)
        compare(capture.copyBounds.x, 780)
    }
    // ── what blurs behind the bar: niri, or the bar's own capture
    function capture() { return find(bar().contentItem, i => "mipmap" in i) }
    function veil() { return find(bar().contentItem, i => "handoffBelow" in i) }
    function blur() { return find(bar().contentItem, i => String(i.source ?? "").endsWith("NiriBlur.qml")).item.blur }
    function test_niri_blurs_behind_the_bar() {
        Quickshell.blurs = true
        ipc("bar", "show")
        for (let i = 0; i < 60 && (i < 5 || bar().slide.active); i++) {
            verify(!capture().mapped, "never captures")
            fuzzyCompare(blur().topBand, 48 * bar().slide.progress, 0.001)
            wait(8)
        }
        rest()
        capture().texture = bar().contentItem
        verify(!pass().visible)
        verify(veil().visible)
        compare(blur().window, bar())
        verify(blur().enabled)
        compare(blur().topBand, 48)
        compare(blur().topBlur, Logic.barBlurMax)
        compare(blur().rightProgress, 0)
        // the same veil as the pass has.
        for (const p of ["band", "progress", "veilMax", "topBand", "topVeilMax", "cornerRadius", "texelScale"]) compare(veil()[p], pass()[p], p)

        ipc("notifications", "open")
        rest()
        compare(blur().rightBand, pass().band)
        verify(blur().rightBand > 0)
        compare(blur().rightProgress, 1)
        compare(blur().rightBlur, Logic.edgeBlurMax)
        ipc("notifications", "close")
        rest()

        shell.niriState.fullscreen = true
        verify(!blur().enabled, "a fullscreen window stays sharp")
        verify(veil().visible)
        verify(!capture().mapped)
        shell.niriState.fullscreen = false
        verify(blur().enabled)
    }
    function test_an_older_niri_doesnt() {
        ipc("bar", "show")
        rest()
        capture().texture = bar().contentItem
        verify(capture().mapped)
        verify(pass().visible)
        verify(!veil().visible)
        // niri changes under a running shell, both ways.
        Quickshell.blurs = true
        verify(!capture().mapped)
        verify(!pass().visible)
        verify(veil().visible)
        Quickshell.blurs = false
        verify(capture().mapped)
        verify(pass().visible)
        verify(!veil().visible)
    }
    // ── the bar and the notification center share the right band
    // what one of their passes draws at a point of the output, over white, as
    // edgeblur.frag and edgeveil.frag do it: { rgb, a }, premultiplied.
    function drawn(e, x, y) {
        const px = x - e.origin.x, py = y - e.origin.y
        if (!e.visible || e.parent.opacity === 0 || px < 0 || py < 0 || px >= e.width || py >= e.height) return { rgb: 0, a: 0 }
        const right = Logic.edgeAt(e.width - px, e.band, e.progress, 0, e.veilMax).veil
        const top = (at) => Logic.edgeAt(at, e.topBand, 1, 0, e.topVeilMax).veil
        const strip = top(e.origin.y), k = e.seamFade > 0 ? Logic.seamWeight(top(y), strip) : 1
        const veil = e.seamFade > 0 ? right : Math.max(right, top(y)), window = (1 - k) * Math.max(right, strip)
        if ("blurMax" in e) return { rgb: k * (1 - veil), a: k + window }
        if (e.handoffBelow > 0 && y >= e.handoffBelow && e.width - px < e.handoffBand) return { rgb: 0, a: 0 }
        return { rgb: 0, a: k * veil + window }
    }
    function passes(name) {
        const all = []
        const walk = (i) => { if ("topVeilMax" in i) all.push(i); for (const c of i.children) walk(c) }
        walk(host(name).contentItem)
        return host(name).visible ? all : []
    }
    // white, 0..1, through all that both draw there.
    function light(x, y) {
        const names = above("bar", "notification-center") ? ["notification-center", "bar"] : ["bar", "notification-center"]
        let c = 1
        for (const name of names) for (const e of passes(name)) {
            const l = drawn(e, x, y)
            c = l.rgb + (1 - l.a) * c
        }
        return c
    }
    // every row of the bar's band, from the bezel to past the center's: each
    // physical pixel darkened once, by the larger of the two as they are now.
    // the center is on whole ones, so both may be a part of one off.
    function once(what, scale, columns) {
        const center = host("notification-center"), p = bar().slide.progress, width = bar().width
        const edge = Math.floor((width - center.band) * scale), strip = Math.floor(32 * scale) / scale
        const off = (Number.isInteger(scale) ? 0.5 : 1) / 255
        for (const px of [columns - 1, columns - 80, edge + 200, edge + 1, edge, edge - 1, edge - 70]) for (let py = 0; py < 60 * scale; py++) {
            const x = (px + 0.5) / scale, y = (py + 0.5) / scale
            const right = center.visible ? Logic.edgeAt(width - x, center.band, center.edgeProgress).veil : 0
            const top = (at) => bar().visible ? Logic.edgeAt(at, 48 * p, 1, 0, Logic.barVeilMax).veil : 0
            let want = 1 - Math.max(right, top(y))
            // over a fullscreen window the center goes from it to its blur there.
            if (shell.niriState.fullscreen && right > 0 && y > strip) want = Logic.seamComposite(1, 1, right, top(y), top(strip))
            // with captures the center covers a bar below it that is on its way out.
            if (!Quickshell.blurs && right > 0 && !shell.barVisible && !above("bar", "notification-center")) want = 1 - right
            const got = light(x, y)
            if (Math.abs(got - want) > off) {
                console.info(what + ": " + Math.round(got * 255) + " of 255 at pixel " + px + "," + py + ", want " + Math.round(want * 255) + ", the bar at " + p.toFixed(2))
                return false
            }
        }
        return true
    }
    function test_the_right_band_is_darkened_once_data() {
        const all = []
        for (const blurs of [true, false]) for (const state of ["center then bar", "bar then center", "held", "hiding", "hiding below", "center comes and goes"])
            all.push({ tag: state + (blurs ? ", niri blurs" : ", captures"), state: state, blurs: blurs, texture: true, full: false })
        // no capture landed for the center; a game under both.
        for (const state of ["bar then center", "held", "hiding"])
            all.push({ tag: state + ", no texture", state: state, blurs: true, texture: false, full: false })
        // nothing pulls the bar in over a game.
        for (const state of ["bar then center", "hiding"])
            all.push({ tag: state + ", fullscreen", state: state, blurs: true, texture: true, full: true })
        // an output's pixels, its scale, and neither edge of the center's band
        // has to be on a whole one. niri rounds the logical size.
        for (const [scale, width, height] of [[1, 1920, 1200], [1.25, 1024, 768], [4 / 3, 1920, 1200], [1.5, 2560, 1600], [1.75, 1920, 1200], [2, 1920, 1200]])
            for (const state of ["center then bar", "held", "hiding", "hiding below"])
                all.push({ tag: state + ", at " + scale.toFixed(2), state: state, blurs: true, texture: true, full: false, scale: scale, width: width, height: height })
        return all
    }
    function test_the_right_band_is_darkened_once(d) {
        Quickshell.blurs = d.blurs
        shell.niriState.fullscreen = d.full
        const center = host("notification-center")
        capture().texture = bar().contentItem
        const snapshot = find(center.contentItem, i => "mipmap" in i), scale = d.scale ?? 1
        if (d.texture) snapshot.texture = center.contentItem
        if (d.scale) {
            capture().pixelRatio = snapshot.pixelRatio = scale
            bar().width = center.width = Math.round(d.width / scale)
            center.height = Math.round(d.height / scale)
        }
        const wrong = []
        const check = (what) => { if (!once(what, scale, d.width ?? 1280)) wrong.push(what) }
        const moving = (what) => {
            for (let i = 0; i < 90 && (i < 4 || bar().slide.active || center.slide.active); i++) { check(what); wait(8) }
            rest()
            check(what + ", at rest")
        }
        const barFirst = ["bar then center", "hiding below", "center comes and goes"].includes(d.state)
        if (barFirst) { ipc("bar", "show"); rest() }
        ipc("notifications", "open")
        moving("the center opens")
        if (d.state === "held") {
            const f = finger(0, 100, 4).to(100, 20)
            wait(300)
            const p = bar().slide.progress
            verify(p > 0.2 && p < 0.9 && !shell.barVisible, "held at " + p)
            check("held")
            f.to(100, 200).up()
            moving("let go")
        } else if (!barFirst) {
            ipc("bar", "show")
            moving("the bar comes")
        }
        if (d.state.startsWith("hiding")) {
            ipc("bar", "hide")
            moving("the bar goes")
        }
        if (d.state === "center comes and goes") {
            ipc("notifications", "close")
            moving("the center closes")
        }
        compare(wrong.filter((w, i) => wrong.indexOf(w) === i).join("; "), "")
    }
    // a veil can't fade what is under it: that does it by itself.
    function test_the_veil_over_a_panel() {
        Quickshell.blurs = true
        open("controls")
        ipc("bar", "show")
        rest()
        verify(above("bar", "control-center"))
        capture().texture = bar().contentItem
        finger(0, 1100, 300).to(1100, 120)
        wait(100)
        verify(page().crossed)
        verify(page().fades)
        verify(!bar().letsThrough)
    }
    function test_a_panel_over_the_bar_fades_out() {
        ipc("bar", "show")
        rest()
        const f = finger(0, 1100, 4).to(1100, 200)
        wait(300)
        verify(above("control-center", "bar"))
        compare(place(panel()).y, 0, "its window reaches under the strip")
        verify(page().crossed, "held under it")
        compare(bar().give, 0, "the bar stays as it is")
        f.to(1100, 500).up()
        rest()
        verify(!page().crossed, "at rest nothing is under it")
        compare(gridTop(), 32, "and it is where it was")
        // not by a key: that takes it away at once.
        shell.request("controls", false)
        wait(60)
        verify(page().crossed, "on its way back too")
        rest()
        ipc("bar", "hide")
        rest()
        ipc("control-center", "open")
        for (let i = 0; i < 20; i++) { verify(!page().crossed, "no bar, nothing to fade under"); wait(8) }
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

    // ── what is drawn, and where, as the bar and the finger move
    function grid() { return find(panel().contentItem, i => "contentY" in i) }
    // where the grid's viewport starts on the output.
    function gridTop() { return grid().mapToItem(null, 0, 0).y + place(panel()).y }
    // a screen the grid is too tall for.
    function low() {
        Quickshell.screen.height = 400
        const p = panel()
        p.height = Qt.binding(() => 400 - (p.margins.top || 0))
        verify(grid().contentHeight > 440)
    }
    // the lowest row with anything in it, on the output. the software renderer
    // draws no shader, so this is the tiles' content, not their glass.
    function lowest() {
        const img = grabImage(panel().contentItem)
        for (let y = panel().height - 1; y >= 0; y--)
            for (let x = 0; x < panel().width; x += 2) if (img.alpha(x, y) > 32) return y + place(panel()).y
        return -1
    }
    function test_nothing_below_the_finger() {
        low()
        const f = finger(0, 1100, 4).to(1100, 40)
        wait(300)
        compare(panel().slide.holder, "strip")
        const y = lowest()
        verify(y > 8 && y <= 41, "down to " + y)
        f.to(1100, 200)
        wait(300)
        verify(lowest() <= 201, "down to " + lowest())
        f.up()
        rest()
        verify(lowest() > 380, "all of the screen, at rest")
    }
    // what is left of the panel at the strip's lower edge, after both passes.
    function share() {
        if (!page().crossed && !page().layer.enabled) return 1
        const own = page().fades ?? true ? Logic.underBar(32, 32) : 1
        return own * (pass().under.y > 0 ? 1 - Logic.underBar(32, 32) : 1)
    }
    function test_one_of_them_fades_it() {
        open("controls")
        ipc("bar", "show")
        rest()
        verify(above("bar", "control-center"))
        compare(share(), 1, "at rest it is clear of both")
        // the pass draws once it has something to blur.
        find(bar().contentItem, i => "mipmap" in i).texture = bar().contentItem
        const f = finger(0, 1100, 300).to(1100, 120)
        wait(100)
        compare(panel().slide.holder, "drag")
        verify(page().crossed, "it still blurs")
        compare(share(), 0.5, "the bar over it")
        // a game's window under them: the bar only darkens.
        shell.niriState.fullscreen = true
        compare(page().fades, true)
        shell.niriState.fullscreen = false
        f.to(1100, 300).up()
        rest()
        ipc("control-center", "close")
        rest()
        open("controls")
        const g = finger(0, 1100, 300).to(1100, 120)
        wait(100)
        verify(above("control-center", "bar"))
        compare(share(), 0.5, "over the bar")
        g.up()
    }
    function test_scrolled_and_still() {
        ipc("bar", "show")
        low()
        open("controls")
        const g = grid()
        g.contentY = g.contentHeight - g.height
        rest()
        const p = page()
        verify(p.crossed)
        verify(!p.layer.enabled, "not all of it offscreen")
        const seam = find(p, i => "fade" in i && "blurMax" in i)
        verify(seam.height === 16 && seam.source.sourceRect.height === 24)
        let frames = 0
        const count = () => frames++
        panel().frameSwapped.connect(count)
        wait(600)
        panel().frameSwapped.disconnect(count)
        compare(frames, 0, "nothing draws")
        // the px that fade take touches as ever.
        for (const y of [90, 36]) {
            const was = g.contentY
            const f = finger(0, 1000, y).to(1000, y + 60)
            verify(g.contentY < was, "a drag from " + y + " scrolls")
            f.up()
            rest()
        }
    }
    // the largest step it makes in a frame or so, on its way.
    function steps(where) {
        let last = where(), most = 0
        for (let i = 0; i < 200 && (i < 10 || Design.Motion.active > 0); i++) {
            wait(4)
            most = Math.max(most, Math.abs(where() - last))
            last = where()
        }
        return most
    }
    function test_the_bar_comes_and_goes() {
        open("controls")
        compare(gridTop(), 0)
        ipc("bar", "show")
        verify(gridTop() < 16, "not at once: " + gridTop())
        verify(steps(gridTop) < 16)
        compare(gridTop(), 32)
        ipc("bar", "hide")
        verify(gridTop() > 16, "nor back: " + gridTop())
        verify(steps(gridTop) < 16)
        rest()
        compare(gridTop(), 0)
        // the end of a scrolled one stays at the screen's.
        ipc("bar", "show")
        low()
        rest()
        grid().contentY = grid().contentHeight - grid().height
        const end = () => gridTop() - grid().contentY + grid().contentHeight
        fuzzyCompare(end(), 400, 0.5)
        ipc("bar", "hide")
        verify(steps(end) < 1)
        fuzzyCompare(end(), 400, 0.5)
        // closed, it is there before it opens.
        ipc("control-center", "close")
        rest()
        ipc("bar", "show")
        ipc("control-center", "open")
        for (let i = 0; i < 30; i++) { compare(gridTop() + panel().slide.offset, 32); wait(4) }
        rest()
    }
    function test_the_bar_under_a_held_pull() {
        // where the panel ends, the finger's place.
        const edge = () => panel().slide.position * panel().slide.travel - panel().slide.lead + gridTop() + panel().slide.offset
        const f = finger(0, 1100, 4).to(1100, 200)
        wait(300)
        fuzzyCompare(edge(), 200, 1)
        ipc("bar", "show")
        verify(steps(edge) < 1, "it stays under the finger")
        fuzzyCompare(edge(), 200, 1)
        f.to(1100, 260)
        wait(200)
        fuzzyCompare(edge(), 260, 1)
        f.up()
        verify(steps(gridTop) < 60)
        rest()
        compare(gridTop(), 32, "let go, it makes room")
        // and under one that drags it back.
        const g = finger(0, 1100, 300).to(1100, 200)
        wait(200)
        const was = gridTop()
        ipc("bar", "hide")
        const most = steps(gridTop)
        verify(most < 1, "it moved " + most + " from " + was + " to " + gridTop() + " held by " + panel().slide.holder)
        g.to(1100, 300).up()
        rest()
        compare(gridTop(), 0)
    }

    // ── the launcher from its icon
    // the controls are asked for over it, and then it again: while it is still
    // leaving (`soon`; the controls come 200ms later, it has gone by then), or
    // once they have come. `maps`: how many windows that takes, none if it turns around.
    function test_whose_place_data() {
        const key = () => ipc("launcher", "open")
        return [
            { tag: "icon, controls, key before unmap", from: tapIcon, back: key, at: hung, soon: true, maps: 0 },
            { tag: "key, controls, icon before unmap", from: key, back: tapIcon, at: centred, soon: true, maps: 0 },
            { tag: "icon, controls, pull before unmap", from: tapIcon, back: pull, at: around, soon: true, maps: 1 },
            { tag: "pull, controls, key before unmap", from: pull, back: key, at: centred, soon: true, maps: 1 },
            { tag: "pull, controls, icon before unmap", from: pull, back: tapIcon, at: hung, soon: true, maps: 1 },
            { tag: "icon, controls, key", from: tapIcon, back: key, at: centred, maps: 1 },
            { tag: "icon, controls, pull", from: tapIcon, back: pull, at: around, maps: 1 },
            { tag: "key, controls, icon", from: key, back: tapIcon, at: hung, maps: 1 },
            { tag: "pull, controls, icon", from: pull, back: tapIcon, at: hung, maps: 1 },
            { tag: "icon asked for, then the key", from: key, back: () => { tapIcon(); key() }, at: centred, maps: 1 }
        ]
    }
    // its exit has begun: the first frame of it, however late that comes.
    function leaving() {
        const until = Date.now() + 3000
        while (launcher().visible && launcher().slide.position >= 1 && Date.now() < until) wait(1)
    }
    function test_whose_place(d) {
        ipc("bar", "show")
        rest()
        d.from()
        rest()
        ipc("control-center", "open")
        leaving()
        verify(launcher().visible && launcher().slide.position < 1 && !shell.launcherOpen, "still leaving")
        if (!d.soon) {
            tryVerify(() => panel().slide.position > 0.3, 1000)
            verify(!launcher().visible, "gone before they came")
        }
        let maps = 0
        launcher().visibleChanged.connect(() => maps += launcher().visible ? 1 : 0)
        d.back()
        rest()
        verify(shell.launcherOpen && !panel().visible)
        compare(maps, d.maps, d.tag)
        d.at(d.tag)
    }
    function test_any_order_data() {
        const out = []
        for (let i = 1; i <= 12; i++) out.push({ tag: "seed " + i, seed: i })
        return out
    }
    function test_any_order(d) {
        low()
        let n = d.seed * 7919
        const pick = k => { n = (n * 1103515245 + 12345) % 2147483648; return Math.floor(n / 65536) % k }
        // who asked last, and for the one on screen.
        let by = "", mapped = ""
        launcher().visibleChanged.connect(() => { if (launcher().visible) mapped = by })
        const wanted = () => shell.surfaces.wanted
        const ask = (who, how) => {
            const was = by, had = wanted() === "launcher" && shell.launcherOpen
            if (!had) by = who
            how()
            if (wanted() !== "launcher") by = was
        }
        const log = []
        for (let i = 0; i < 40; i++) {
            const what = pick(8)
            log.push(what)
            const said = "seed " + d.seed + ": " + log.join()
            if (what === 0) { if (at(icon.x, icon.y) === "bar") ask("icon", tapIcon) }
            else if (what === 1) ask("key", () => ipc("launcher", "open"))
            else if (what === 2) ask("key", () => ipc("launcher", "toggle"))
            else if (what === 3) { if (wanted() !== "launcher") ask("pull", () => finger(1, pulledAt, 4)?.to(pulledAt, 150).up()) }
            else if (what === 4) ipc("control-center", "toggleControlCenter")
            else if (what === 5) ipc("bar", "toggle")
            else {
                // one that catches it leaving moves it on from where it was.
                const fresh = !panel().visible
                const f = finger(2, 1100, 4)
                if (!f) continue
                const y = 40 + pick(220)
                f.to(1100, y)
                for (let k = 0; k < 2; k++) {
                    wait(260)
                    if (fresh && panel().slide.holder === "strip") verify(lowest() <= y + 1, said + " held at " + y + ", down to " + lowest())
                    if (what === 7 && k === 0) ipc("bar", "toggle")
                }
                f.up()
            }
            if (pick(3) === 0) rest()
            else wait(pick(160))
            if (shell.launcherOpen && launcher().slide.settled && launcher().slide.position === 1 && launcher().visible) {
                rest()
                if (shell.launcherOpen) compare(look().x, mapped === "icon" ? 8 : mapped === "pull" ? pulledAt - look().width / 2 : (1280 - look().width) / 2, said + " by " + mapped)
            }
        }
        rest()
        if (panel().visible) compare(gridTop(), shell.barVisible ? 32 : 0, "where the bar leaves it")
    }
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
        const capture = find(launcher().contentItem, i => "glassColumn" in i)
        compare(capture.copyBounds.x, look().x - 80)
        tapIcon()
        verify(!shell.launcherOpen, "the icon closes that one too")
        centred("in place")
        rest()
        pull()
        rest()
        around("the drop")
        compare(capture.copyBounds.x, look().x - 80)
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
            wait(30)
            const l = launcher()
            let last = look(), turned = null
            verify(l.visible && last.width < 460 && last.width > 40, "half way: " + last.width)
            // a tap takes a frame or two to arrive, and it leaves meanwhile: what
            // was drawn last before the turn, and right after it.
            const moved = () => { if (!l.isOpen) last = look() }
            const turn = () => turned = look()
            l.slide.positionChanged.connect(moved)
            l.isOpenChanged.connect(turn)
            back()
            l.slide.positionChanged.disconnect(moved)
            l.isOpenChanged.disconnect(turn)
            verify(turned !== null && last.width < 460)
            for (const k of ["x", "y", "width", "height"]) verify(Math.abs(turned[k] - last[k]) < 0.5, k + " jumped: " + last[k] + " to " + turned[k])
            compare(turned.x, 8)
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
        wait(30)
        verify(launcher().visible)
        tapIcon()
        rest()
        verify(shell.launcherOpen)
        centred("the one from the key")
    }
    // going back into the icon, it is not what a pull draws out.
    function test_a_pull_as_it_leaves_is_a_new_one() {
        ipc("bar", "show")
        rest()
        tapIcon()
        rest()
        tapIcon()
        wait(30)
        verify(launcher().visible && look().width > 104, "leaving")
        const f = finger(0, pulledAt, 4).to(pulledAt, 44, 3)
        wait(100)
        const at = look()
        verify(launcher().visible && at.width <= 104 && Math.abs(at.x + at.width / 2 - pulledAt) < 2, "a drop, under the finger: " + JSON.stringify(at))
        f.to(pulledAt, 150).up()
        rest()
        verify(shell.launcherOpen)
        around("where it tore off")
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

    // ── the icons beside the clock (verticals/bar.ts)
    readonly property var allOn: ({
        dnd: { on: true }, awake: { on: true }, record: { phase: "on", picture: "Built-in" },
        wifi: { enabled: true, connecting: null, current: "w", networks: [{ id: "w", signal: 80 }] },
        sound: { bound: true, muted: false, volume: 50, current: "s", sinks: [{ id: "s", label: "speakers" }] },
        battery: { percent: 100, charging: false }
    })
    function registry() { return shell.data.find(d => "cardKeys" in d) }
    function known(over) { registry().states = Object.assign({}, allOn, over) }
    function statusIcon(id) { return find(bar().contentItem, i => i.objectName === "status-" + id) }
    function clock() { return find(bar().contentItem, i => "currentTime" in i) }
    function leftOf(i) { return i.mapToItem(null, 0, 0).x }
    readonly property var iconIds: ["record", "awake", "quiet", "sound", "wifi", "battery"]
    function shownIcons() { return iconIds.filter(id => statusIcon(id).visible) }
    // each beside the next, all of them between the workspaces and the clock.
    function apart(what) {
        const row = shownIcons().map(id => ({ from: leftOf(statusIcon(id)), to: leftOf(statusIcon(id)) + statusIcon(id).width }))
        const spaces = find(bar().contentItem, i => i.objectName === "workspaces")
        let at = leftOf(spaces) + spaces.width
        for (const r of row) { verify(r.from >= at - 0.01, what + ": " + r.from + " under " + at); at = r.to }
        verify(at <= leftOf(clock()) + 0.01, what + ": over the clock")
        verify(leftOf(clock()) + clock().width <= bar().width, what)
    }
    function test_the_icons_are_there_from_the_first_frame() {
        known({})
        compare(registry().held.filter(h => h.startsWith("battery card:bar-")).length, 0, "nothing reads the battery for a hidden bar")
        ipc("bar", "show")
        compare(registry().held.filter(h => h.startsWith("battery card:bar-")).length, 1)
        compare(shownIcons(), iconIds)
        for (const id of iconIds) compare(statusIcon(id).opacity, 1, id)
        const made = find(statusIcon("battery"), i => "pointSize" in i)
        rest()
        apart("wide")
        // changed while it is away: another symbol, not one that morphs.
        ipc("bar", "hide")
        rest()
        compare(registry().held.filter(h => h.startsWith("battery card:bar-")).length, 0)
        known({ battery: { percent: 10, charging: false } })
        ipc("bar", "show")
        const now = find(statusIcon("battery"), i => "pointSize" in i)
        compare(now.name, "battery.0percent")
        verify(now !== made)
    }
    // quickshell renames a screen that is gone before its windows go.
    function test_an_unplugged_output_lets_the_battery_go() {
        known({})
        const reg = registry()
        const held = () => reg.held.filter(h => h.startsWith("battery card:bar-"))
        ipc("bar", "show")
        rest()
        compare(held().length, 1)
        const first = held()[0]
        ipc("bar", "hide")
        rest()
        ipc("bar", "show")
        rest()
        compare(held().length, 1)
        verify(held()[0] !== first, "its own key every time")
        Quickshell.screen.name = "{ NULL SCREEN }"
        Quickshell.screens = []
        tryVerify(() => held().length === 0, 1000, "still held: " + held())
    }
    function test_a_charging_battery_shows_only_its_level() {
        const charging = { battery: { percent: 5, charging: true } }
        known(charging)
        ipc("bar", "show")
        rest()
        const drawn = () => find(statusIcon("battery"), i => "pointSize" in i).name
        compare(drawn(), "battery.0percent")
        verify(!find(statusIcon("battery"), i => i.visible && /%$/.test(i.text ?? "")), "no percentage even with room")
        known({ battery: { percent: 40, charging: true } })
        compare(drawn(), "battery.50percent")
        ipc("bar", "hide")
        rest()
        Quickshell.screen.width = bar().width = 400
        ipc("bar", "show")
        rest()
        verify(statusIcon("battery").visible)
        compare(drawn(), "battery.50percent")
    }
    // the real NetworkModule.qml, over two adapters.
    Component { id: networkType; NetworkModule {} }
    function test_the_second_adapter_counts() {
        const apart = { name: "home", signalStrength: 0.9, connected: false, state: 0 }
        const joined = { name: "home", signalStrength: 0.4, connected: true, state: 2 }
        Networking.devices = { values: [{ type: 1, name: "wlan0", connected: false, networks: { values: [apart] } }, { type: 1, name: "wlan1", connected: true, networks: { values: [joined] } }] }
        const module = networkType.createObject(test)
        compare(module.device.name, "wlan0", "the controls' adapter is as it was")
        compare(module.links, { wired: false, signal: 40, joining: false })
        known({ wifi: { enabled: true, connecting: null, current: null, networks: [] } })
        ipc("bar", "show")
        const drawn = () => find(statusIcon("wifi"), i => "pointSize" in i)
        compare(drawn().name, "wifi.slash")
        registry().links = module.links
        compare(drawn().name, "wifi")
        module.destroy()
    }
    function test_the_icons_change_in_sight() {
        known({ record: { phase: "off", picture: "" }, dnd: { on: false } })
        ipc("bar", "show")
        rest()
        compare(shownIcons(), ["awake", "sound", "wifi", "battery"])
        const speaker = find(statusIcon("sound"), i => "pointSize" in i), clockAt = leftOf(clock()), wifiAt = leftOf(statusIcon("wifi"))
        known({ sound: Object.assign({}, allOn.sound, { muted: true }) })
        compare(find(statusIcon("sound"), i => "pointSize" in i), speaker, "the same one, renamed")
        compare(speaker.name, "speaker.slash.fill")
        verify(statusIcon("record").opacity < 1, "it comes in")
        tryCompare(statusIcon("record"), "opacity", 1, 1000)
        compare(leftOf(statusIcon("wifi")), wifiAt)
        compare(leftOf(clock()), clockAt)
        known({ record: { phase: "off", picture: "" } })
        verify(statusIcon("record").visible, "and goes out")
        tryCompare(statusIcon("record"), "visible", false, 1000)
    }
    function test_the_icons_fit_data() {
        return [1280, 600, 440, 400, 360, 330].map(w => ({ tag: String(w), width: w }))
    }
    function test_the_icons_fit(d) {
        Quickshell.screen.width = d.width
        bar().width = d.width
        known({})
        ipc("bar", "show")
        rest()
        apart(d.tag)
        if (d.width >= 600) compare(shownIcons(), iconIds)
    }
    // so narrow that the workspaces and the clock alone are too wide for it: the
    // icons leave them exactly where they are with no icons in the row at all.
    function test_no_icon_adds_to_a_row_too_narrow() {
        Quickshell.screen.width = 300
        bar().width = 300
        const spaces = find(bar().contentItem, i => i.objectName === "workspaces"), row = statusIcon("wifi").parent
        const places = () => [leftOf(spaces), spaces.width, leftOf(clock()), clock().width].map(x => x.toFixed(2)).join()
        known({})
        row.visible = false
        ipc("bar", "show")
        rest()
        const bare = places()
        console.info("workspaces and clock at 300:", bare)
        verify(leftOf(clock()) < leftOf(spaces) + spaces.width || leftOf(clock()) + clock().width > 300 - 12, "the case this is about: " + bare)
        row.visible = true
        wait(50)
        compare(places(), bare)
        compare(shownIcons(), [])
        compare(row.width, 0)
    }
    function test_a_tap_on_an_icon_is_one_on_the_bar() {
        known({})
        ipc("bar", "show")
        open("controls")
        const i = statusIcon("sound")
        tap(leftOf(i) + 6, 16)
        rest()
        compare(shell.surfaces.wanted, "none")
    }
}
