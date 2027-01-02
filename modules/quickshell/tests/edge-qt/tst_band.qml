// what blurs behind the bar and the notification center, niri or a capture, and
// that each pixel of the band they share is darkened and blurred once, in the
// real shell.qml (./ShellCase.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell
import "design" as Design
import "primitives/FrameLogic.js" as Logic

ShellCase {
    id: test
    name: "band"

    function bar() { return host("bar") }
    function pass() { return find(bar().contentItem, i => "topBlurMax" in i) }
    function above(a, b) {
        const order = name => windows.find(e => e.name === name).order
        return order(a) > order(b)
    }
    function cleanup() {
        Quickshell.screen.width = 1280
        Quickshell.screen.height = 800
        Quickshell.blurs = false
        Quickshell.shares = false
        Quickshell.captures = true
        Quickshell.screen.name = "eDP-1"
        Quickshell.screens = [Quickshell.screen]
        shell.destroy()
        windows = []
        wait(30)
        compare(Design.Motion.active, 0)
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
        // this niri leaves the center its capture, and the strip's part is the bar's.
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
    // ── and behind the notification center
    function side() { return find(host("notification-center").contentItem, i => "mipmap" in i) }
    function sideBlur() { return find(host("notification-center").contentItem, i => String(i.source ?? "").endsWith("NiriBlur.qml")).item.blur }
    function sidePass() { return find(host("notification-center").contentItem, i => "blurMax" in i) }
    function sideVeil() { return find(host("notification-center").contentItem, i => "handoffBelow" in i) }
    function softened() { return find(host("notification-center").contentItem, i => i.sourceItem !== undefined && i.textureSize !== undefined && i.parent === sidePass().parent) }
    function list() { return find(host("notification-center").contentItem, i => i.objectName === "centerList") }
    function test_niri_blurs_behind_the_center() {
        Quickshell.blurs = Quickshell.shares = true
        verify(!sideBlur().enabled)
        ipc("bar", "show")
        ipc("notifications", "open")
        rest()
        compare(sideBlur().window, host("notification-center"))
        verify(sideBlur().enabled)
        for (const [ask, p] of [["rightBand", "band"], ["rightProgress", "progress"], ["rightVeil", "veilMax"], ["topVeil", "topVeilMax"]])
            compare(sideBlur()[ask], sideVeil()[p], p)
        compare(sideBlur().rightBlur, Logic.edgeBlurMax)
        compare(sideBlur().topBand, 0)
        compare(sideBlur().seamEnd, 0)
        // the veil alone, from the top, and no capture without a card.
        verify(sideVeil().visible)
        compare(sideVeil().y, 0)
        verify(!softened().visible)
        verify(!sidePass().visible)
        verify(!side().mapped)
        // a card refracts the softened band, which still isn't painted.
        send()
        tryVerify(() => side().mapped && side().active)
        side().texture = host("notification-center").contentItem
        verify(sidePass().visible)
        compare(softened().sourceItem, sidePass())
        verify(softened().hideSource)
        verify(!softened().visible)
        verify(sideVeil().visible)
        const glass = []
        const walk = (i) => { if ("backdropSource" in i) glass.push(i); for (const c of i.children) walk(c) }
        tryVerify(() => { glass.length = 0; walk(host("notification-center").contentItem); return glass.length > 0 })
        for (const g of glass) compare(g.backdrop, softened())
        host("notification-center").history.clearAll()
        tryVerify(() => !sidePass().visible)
        // under the veil over a game it comes in from the strip.
        shell.niriState.fullscreen = true
        verify(!blur().enabled)
        verify(sideBlur().enabled)
        compare(sideBlur().seamTop, 32)
        compare(sideBlur().seamEnd, 48)
        ipc("bar", "hide")
        rest()
        compare(sideBlur().seamEnd, 0)
        shell.niriState.fullscreen = false
        ipc("notifications", "close")
        rest()
        verify(!sideBlur().enabled)
    }
    // two windows can't commit together: whatever one does only once the other
    // has, is a frame with neither or both.
    function test_the_bar_hands_nothing_over() {
        Quickshell.blurs = Quickshell.shares = true
        ipc("bar", "show")
        rest()
        const asks = ["enabled", "topBand", "topBlur", "rightBand", "rightProgress", "rightBlur", "seamTop", "seamEnd"]
        const draws = ["visible", "height", "band", "progress", "topBand", "handoffBelow", "handoffBand", "seamFade"]
        const now = () => JSON.stringify([asks.map(p => blur()[p]), draws.map(p => p === "handoffBand" ? 0 : veil()[p])])
        const alone = now(), moving = () => {
            for (let i = 0; i < 60 && (i < 4 || host("notification-center").slide.active); i++) { compare(now(), alone); wait(8) }
            rest()
            compare(now(), alone)
        }
        ipc("notifications", "open")
        moving()
        ipc("notifications", "close")
        moving()
        // nor is the center's blur or veil about the strip, whose end it can't see.
        ipc("notifications", "open")
        rest()
        const side = () => JSON.stringify([asks.map(p => sideBlur()[p]), sideVeil().y, sideVeil().height])
        const without = side()
        ipc("bar", "hide")
        for (let i = 0; i < 60 && (i < 4 || bar().slide.active); i++) { compare(side(), without); wait(8) }
        rest()
        compare(side(), without)
    }
    // ── the center's capture is for its cards
    function test_cards_without_glass_are_not_there() {
        Quickshell.blurs = Quickshell.shares = true
        Quickshell.captures = false
        ipc("notifications", "open")
        rest()
        const edge = find(host("notification-center").contentItem, i => i.target === list() && "hiddenTop" in i)
        for (let i = 0; i < 14; i++) send()
        tryVerify(() => side().mapped && list().contentHeight > list().height)
        verify(!edge.active, "nor drawn by what blurs the list's ends")
        // what takes input there: nothing in the list.
        const at = list().mapToItem(null, list().width / 2, 60)
        verify(!list().enabled)
        side().landed = true
        verify(list().visible && list().enabled)
        tryVerify(() => edge.active)
        // the capture ends under a finger: the list stays.
        const f = finger(0, at.x, at.y)
        side().landed = false
        verify(list().visible && list().enabled)
        f.up()
        ipc("notifications", "close")
        rest()
    }
    function test_an_empty_center_waits_for_no_capture() {
        Quickshell.blurs = Quickshell.shares = true
        Quickshell.captures = false
        ipc("notifications", "open")
        compare(host("notification-center").slide.revealed, true)
        rest()
        verify(!side().mapped, "nothing to capture for")
        verify(sideVeil().visible)
        // the first card waits for its glass, and nothing else does.
        send()
        tryVerify(() => side().mapped)
        verify(!list().visible)
        verify(!list().enabled)
        wait(80)
        verify(!list().visible, "no frame yet")
        compare(host("notification-center").slide.position, 1)
        side().landed = true
        verify(list().visible && list().enabled)
        // from then on it runs, so the next card never has an old frame behind
        // it, however long a new one would take.
        host("notification-center").history.clearAll()
        tryVerify(() => !host("notification-center").lensed)
        for (let i = 0; i < 20; i++) { verify(side().mapped && side().active); wait(10) }
        send()
        tryVerify(() => host("notification-center").lensed)
        verify(side().mapped && side().active)
        verify(list().visible && list().enabled)
        ipc("notifications", "close")
        rest()
        verify(!side().mapped)
        // with a card from the start, all of it waits, as before.
        ipc("notifications", "open")
        tryVerify(() => side().mapped)
        verify(!host("notification-center").slide.revealed)
        side().landed = true
        verify(host("notification-center").slide.revealed)
        verify(list().visible)
    }
    function test_a_niri_that_shares_nothing_leaves_the_center_its_capture() {
        for (const blurs of [true, false]) {
            Quickshell.blurs = blurs
            ipc("notifications", "open")
            rest()
            side().texture = host("notification-center").contentItem
            verify(!sideBlur().enabled)
            verify(side().active)
            verify(sidePass().visible)
            verify(softened().visible)
            verify(!sideVeil().visible)
            ipc("notifications", "close")
            rest()
        }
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
        const from = e.seamTop ?? e.origin.y, inSeam = e.seamFade > 0 && y >= from
        const strip = top(from), k = inSeam ? Logic.seamWeight(top(y), strip) : 1
        const veil = inSeam ? right : Math.max(right, top(y)), window = (1 - k) * Math.max(right, strip)
        if ("blurMax" in e) return { rgb: k * (1 - veil), a: k + window }
        if (e.besides > 0) return { rgb: 0, a: 1 - (1 - k * veil - window) / (1 - top(y)) }
        if (e.handoffBelow > 0 && y >= e.handoffBelow && e.width - px < e.handoffBand) return { rgb: 0, a: 0 }
        return { rgb: 0, a: k * veil + window }
    }
    function passes(name) {
        const all = []
        const walk = (i) => { if ("topVeilMax" in i) all.push(i); for (const c of i.children) walk(c) }
        walk(host(name).contentItem)
        // what the cards alone refract isn't painted.
        return host(name).visible ? all.filter(e => name === "bar" || !Quickshell.shares || !("blurMax" in e)) : []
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
            const edge = Quickshell.shares ? 32 * p : strip
            let want = 1 - Math.max(right, top(y))
            // over a fullscreen window the center goes from it to its blur there.
            if (shell.niriState.fullscreen && right > 0 && y > edge) want = Logic.seamComposite(1, 1, right, top(y), top(edge))
            // with captures the center covers a bar below it that is on its way out.
            if (!Quickshell.blurs && right > 0 && !shell.barVisible && !above("bar", "notification-center")) want = 1 - right
            const got = light(x, y)
            if (Math.abs(got - want) > off) {
                console.info(what + ": " + Math.round(got * 255) + " of 255 at pixel " + px + "," + py + ", want " + Math.round(want * 255) + ", the bar at " + p.toFixed(2))
                return false
            }
            if (Quickshell.shares && !alike(what, x, y)) return false
        }
        return true
    }
    // niri blurs by the larger radius of the two, which has to be that of the veils.
    function alike(what, x, y) {
        const center = host("notification-center"), game = shell.niriState.fullscreen
        const ask = (w, b) => !w.visible || !b.enabled || y >= w.height ? 0
            : (b.seamEnd > 0 && y < b.seamTop ? 0 : b.seamEnd > 0 ? Logic.seamWeight(Logic.edgeAt(y, b.seamEnd, 1).veil, Logic.edgeAt(b.seamTop, b.seamEnd, 1).veil) : 1)
                * Math.max(Logic.edgeAt(w.width - x, b.rightBand, b.rightProgress, b.rightBlur).radius, Logic.edgeAt(y, b.topBand, 1, b.topBlur).radius)
        const got = Math.max(ask(bar(), blur()), ask(center, sideBlur())), p = bar().slide.progress
        const right = center.visible && center.revealed ? Logic.edgeAt(center.width - x, center.band, center.edgeProgress).radius : 0
        const top = (at) => bar().visible ? Logic.edgeAt(at, 48 * p, 1, Logic.barBlurMax).radius : 0
        const k = !game || top(0) === 0 ? 1 : y < 32 * p ? 0 : Logic.seamWeight(top(y), top(32 * p))
        const want = Math.max(right * k, game ? 0 : top(y))
        // the center's band starts on a whole pixel.
        if (Math.abs(got - want) > 0.15) {
            console.info(what + ": niri blurs " + got.toFixed(2) + " at " + x + "," + y + ", want " + want.toFixed(2))
            return false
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
        // and with the center's blur niri's too.
        const shared = all.filter(d => d.blurs && !(d.scale && Number.isInteger(d.scale)))
        return all.concat(shared.map(d => Object.assign({}, d, { tag: d.tag + ", both", shares: true })))
    }
    function test_the_right_band_is_darkened_once(d) {
        Quickshell.blurs = d.blurs
        Quickshell.shares = d.shares ?? false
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
}
