// primitives/NavigationBlob.qml through its own functions. ./run.ts runs it.
import QtQuick
import QtTest
import "primitives" as Primitives
import "design" as Design
import "launcher/LauncherLogic.js" as Drops
import "primitives/FrameLogic.js" as Logic

Item {
    id: scene
    width: 640
    height: 400
    Rectangle { id: backdrop; anchors.fill: parent; color: "white" }
    // four colours around `cross`.
    Item {
        id: painting
        property point cross
        anchors.fill: parent
        visible: false
        Rectangle { anchors.fill: parent; color: "yellow" }
        Rectangle { width: painting.cross.x; height: parent.height; color: "blue" }
        Rectangle { width: parent.width; height: painting.cross.y; color: "lime" }
        Rectangle { width: painting.cross.x; height: painting.cross.y; color: "red" }
    }
    ShaderEffectSource { id: seen; anchors.fill: parent; visible: false; sourceItem: painting.visible ? painting : backdrop }
    Primitives.NavigationBlob { id: blob; anchors.fill: parent }
    property int frames: 0
    Connections { target: scene.Window.window; function onFrameSwapped() { scene.frames++ } }

    TestCase {
        name: "blob"
        when: windowShown

        readonly property var swipes: [
            { tag: "left up", zone: "left", dir: "up", from: Qt.point(4, 300), to: Qt.point(24, 160) },
            { tag: "right down", zone: "right", dir: "down", from: Qt.point(636, 100), to: Qt.point(616, 240) },
            { tag: "bottom left", zone: "bottom", dir: "left", from: Qt.point(400, 396), to: Qt.point(240, 380) },
            { tag: "bottom up", zone: "bottom", dir: "up", from: Qt.point(300, 396), to: Qt.point(310, 336) }
        ]
        function drawn() { return blob.children.filter(b => b.drop) }
        function held() { return blob.children.find(b => b.phase === "held") }
        // what a finger that deep has out, with and without a glyph.
        function shape(deep, told) { return Drops.dropTall(Logic.beadShape(Logic.beadDepth(deep), told ? 1 : 0).tip, 0) }
        // the bead's middle on the output.
        function bead(body) { return body.mapToItem(scene, body.drop.x, body.drop.y) }
        property string was: ""
        function still() {
            was = ""
            tryVerify(() => {
                const now = JSON.stringify(blob.children.map(b => b.drop ?? null)), same = now === was
                was = now
                if (!same) wait(30)
                return same && Design.Motion.active <= 2
            }, 3000)
        }
        function swipe(d) {
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.to.x, d.to.y, d.dir, true)
            still()
        }
        // a held one's springs count as active, and move nothing.
        function init() {
            blob.reset()
            blob.backdrop = null
            painting.visible = false
            verify(!blob.active && !blob.visible)
            compare(Design.Motion.active, 0)
        }

        function test_held_data() { return swipes }
        function test_held(d) {
            swipe(d)
            compare(blob.phase, "held")
            const b = held(), at = bead(b)
            const along = d.zone === "bottom" ? "x" : "y", inward = d.zone === "bottom" ? "y" : "x"
            fuzzyCompare(at[along], d.to[along], 0.01)
            compare(b.drop.tear, 0)
            verify(b.drop.neck > 0)
            const off = p => Math.abs(p[inward] - (d.zone === "bottom" ? 400 : d.zone === "left" ? 0 : 640))
            fuzzyCompare(off(at), Math.abs(shape(off(d.to), true).y), 0.5)
            // it still waits to be told, and moves nothing.
            const was = JSON.stringify(b.drop)
            wait(300)
            compare(blob.phase, "held")
            compare(JSON.stringify(b.drop), was)
        }

        function test_ends_data() { return swipes }
        function test_ends(d) {
            swipe(d)
            const b = held(), along = b.drop.x
            const seen = []
            const see = () => { if (b.drop) seen.push(b.drop) }
            b.dropChanged.connect(see)
            blob.retract()
            compare(blob.phase, "retracting")
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(!blob.visible)
            compare(blob.phase, "idle")
            compare(Design.Motion.active, 0)
            verify(seen.length > 3)
            const last = seen[seen.length - 1]
            {
                // the neck takes it back, where it is.
                verify(seen.every(s => Math.abs(s.x - along) < 0.01))
                // the frame before it is gone: it goes in at speed.
                verify(Drops.dropField(last.x, 9, last) > 0, `left to vanish: ${JSON.stringify(seen.slice(-4))}`)
            }
        }

        function test_only_the_held_one_ends() {
            blob.retract()
            blob.follow(10, 10, "up", true)
            verify(!blob.active)
            swipe(swipes[0])
            blob.retract()
            const b = drawn()[0], x = b.drop.x
            blob.follow(24, 20, "up", false)
            compare(blob.phase, "retracting")
            compare(b.drop.x, x)
        }

        function test_new_contact() {
            swipe(swipes[0])
            const old = held()
            blob.retract()
            wait(60)
            blob.begin("bottom", 320, 398)
            blob.follow(320, 380, "up", false)
            verify(held() !== old)
            compare(drawn().length, 2)
            compare(blob.phase, "held")
            fuzzyCompare(bead(held()).x, 320, 0.01)
            compare(old.zone, "left")
            tryVerify(() => old.phase === "idle", 1000)
            compare(blob.phase, "held")
            verify(blob.active)
        }

        function test_begin_twice() {
            swipe(swipes[0])
            const old = held()
            blob.begin("right", 636, 200)
            compare(old.phase, "retracting")
            blob.follow(634, 230, "down", false)
            compare(held().zone, "right")
        }

        function test_same_tick() {
            blob.begin("left", 4, 300)
            blob.follow(20, 200, "up", true)
            blob.retract()
            verify(blob.active)
            tryVerify(() => !blob.active, 1000)
            compare(Design.Motion.active, 0)
        }

        function sign(body) { return body.children.find(c => "solid" in c) }
        // what the finger does, and what it must say it does.
        readonly property var signs: [
            { zone: "right", dir: "up", dx: -4, dy: -33, hint: "workspace-down" },
            { zone: "right", dir: "down", dx: -4, dy: 33, hint: "workspace-up" },
            { zone: "bottom", dir: "up", dx: 0, dy: -33, hint: "overview" },
            { zone: "bottom", dir: "left", dx: -33, dy: -4, hint: "column-right" },
            { zone: "bottom", dir: "right", dx: 33, dy: -4, hint: "column-left" },
            { zone: "left", dir: "up", dx: 4, dy: -33, hint: "workspace-down" },
            { zone: "left", dir: "down", dx: 4, dy: 33, hint: "workspace-up" }
        ].map(d => Object.assign(d, { tag: d.zone + " " + d.dir }))
        function test_sign_data() { return signs }
        function test_sign(d) {
            const from = d.zone === "bottom" ? Qt.point(320, 396) : Qt.point(d.zone === "left" ? 4 : 636, 200)
            const finger = Qt.point(from.x + d.dx, from.y + d.dy)
            blob.begin(d.zone, from.x, from.y)
            blob.follow(finger.x, finger.y, d.dir, false)
            const b = held(), g = sign(b)
            still()
            verify(g.visible)
            compare(blob.hint, d.hint)
            // upright, in the bead.
            const mid = g.mapToItem(scene, 12, 12)
            const top = g.mapToItem(scene, 12, 0)
            fuzzyCompare(top.x, mid.x, 0.01)
            fuzzyCompare(top.y, mid.y - 12 * g.scale, 0.01)
            for (const [x, y] of [[0, 0], [24, 0], [24, 24], [0, 24]]) {
                const p = g.mapToItem(b, x, y)
                verify(Drops.dropField(p.x, p.y, b.drop) < 0, "outside the bead")
            }
        }

        // undecided, or going nowhere: it shows, on the finger, and says nothing.
        function test_plain_data() { return [{ tag: "left", zone: "left" }, { tag: "right", zone: "right" }, { tag: "bottom", zone: "bottom" }] }
        function test_plain(d) {
            const at = i => d.zone === "bottom" ? Qt.point(320, 400 - i) : Qt.point(d.zone === "left" ? i : 640 - i, 200)
            blob.begin(d.zone, at(4).x, at(4).y)
            verify(blob.active)
            for (const i of [4, 7, 20, 60, 79, 120, 300]) {
                blob.follow(at(i).x, at(i).y, null, false)
                still()
                compare(blob.hint, "")
                verify(!sign(held()).visible)
                fuzzyCompare(held().drop.y, shape(i < 40 ? Logic.previewDepth(i) : i, false).y, 0.02)
                compare(held().drop.tear, 0)
            }
        }
        // along the edge wherever the finger is, into the screen as far as the rule has it.
        function test_everywhere_data() { return test_plain_data() }
        function test_everywhere(d) {
            const bottom = d.zone === "bottom", span = bottom ? 640 : 400, room = bottom ? 400 : 640
            blob.begin(d.zone, bottom ? 320 : d.zone === "left" ? 4 : 636, bottom ? 396 : 200)
            for (const i of [10, 60, 150, room - 120, room - 1]) for (const a of [0, 30, span / 2, span - 30, span]) {
                const p = bottom ? Qt.point(a, room - i) : Qt.point(d.zone === "left" ? i : room - i, a)
                blob.follow(p.x, p.y, bottom ? "up" : "down", true)
                still()
                const b = held(), c = bead(b), r = b.drop.r, along = bottom ? c.x : c.y, inward = bottom ? 400 - c.y : d.zone === "left" ? c.x : 640 - c.x
                fuzzyCompare(along, Math.min(Math.max(a, 60), span - 60), 0.01)
                fuzzyCompare(inward, shape(i, true).y, 1)
                verify(along - r >= 0 && along + r <= span, `cut: ${c}`)
            }
        }
        // a wobble is no decision: the same bead, saying the same.
        function test_wobble_data() { return swipes }
        function test_wobble(d) {
            swipe(d)
            const b = held(), was = blob.hint, along = b.drop.x
            for (let i = 0; i < 6; i++) {
                blob.follow(d.to.x, d.to.y, i % 2 ? d.dir : null, i % 2 === 1)
                verify(held() === b)
                compare(blob.hint, was)
                fuzzyCompare(b.drop.x, along, 0.01)
                still()
            }
            compare(sign(b).shown, 1)
        }

        // glass at its far side, of what is really there; black by the bezel.
        function test_glass_data() { return swipes }
        function test_glass(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            const bottom = d.zone === "bottom"
            painting.visible = true
            blob.backdrop = seen
            // deep enough for some of it to be clear.
            swipe(Object.assign({}, d, { to: bottom ? Qt.point(d.to.x, 250) : Qt.point(d.zone === "left" ? 150 : 490, d.to.y) }))
            const b = held(), at = bead(b), clear = b.drop.tip - b.drop.y - 23, into = bottom ? Qt.point(0, -1) : Qt.point(d.zone === "left" ? 1 : -1, 0)
            const spot = (far, side) => Qt.point(Math.round(at.x + into.x * far + (bottom ? side : 0)), Math.round(at.y + into.y * far + (bottom ? 0 : side)))
            const read = (shot, far, side) => { const p = spot(far, side); return shot.pixel(p.x, p.y) }
            // which of the four it is, however dark.
            const name = c => {
                const most = Math.max(c.r, c.g, c.b)
                verify(most > 0.06, `black: ${c}`)
                return [c.r, c.g, c.b].map(v => v > most * 0.6 ? 1 : 0).join("")
            }
            const painted = p => p.y < painting.cross.y ? p.x < painting.cross.x ? "100" : "010" : p.x < painting.cross.x ? "001" : "110"
            // inside the bevel it shows what is under it, each way up.
            painting.cross = spot(clear, 0)
            wait(50)
            let shot = grabImage(scene)
            const all = new Set()
            for (const far of [clear - 7, clear + 7]) for (const side of [-20, 20]) {
                all.add(painted(spot(far, side)))
                compare(name(read(shot, far, side)), painted(spot(far, side)), `${far}, ${side}`)
            }
            compare(all.size, 4)
            // in the bevel, what is further in, at the very rim mirrored: a lens, not a window.
            const rim = b.drop.r - 4
            painting.cross = spot(rim - 1.5, 0)
            wait(50)
            shot = grabImage(scene)
            for (const side of [-9, 9]) {
                verify(painted(spot(rim, side)) !== painted(spot(rim - 8, side)))
                const seen = name(read(shot, rim, side))
                verify([-side, side].some(s => seen === painted(spot(rim - 8, s))), `unbent, ${side}: ${seen}`)
            }
            const near = read(shot, 2 - Math.floor(b.drop.y), 8)
            verify(near.r + near.g + near.b < 0.1, `not the bezel's: ${near}`)
            // it follows, and without one it is black.
            painting.visible = false
            wait(50)
            shot = grabImage(scene)
            const white = read(shot, clear, 8)
            verify(Math.min(white.r, white.g, white.b) > 0.06, `frozen: ${white}`)
            blob.backdrop = null
            still()
            shot = grabImage(scene)
            compare(read(shot, clear, 8), "#000000")
        }
        // over white, the worst there is: what is around the glyph is still dark enough.
        function test_glass_reads_data() { return swipes }
        function test_glass_reads(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            blob.backdrop = seen
            swipe(d)
            const g = sign(held()), mid = g.mapToItem(scene, 12, 12), ink = g.ink
            const lin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
            const lum = c => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
            const shot = grabImage(scene)
            for (const [x, y] of [[-17, -17], [17, -17], [-17, 17], [17, 17], [0, -19], [0, 19], [-19, 0], [19, 0]]) {
                const ratio = (lum(ink) + 0.05) / (lum(shot.pixel(Math.round(mid.x + x), Math.round(mid.y + y))) + 0.05)
                verify(ratio > 3, `${ratio} at ${x}, ${y}`)
            }
        }
        // sooner than it is gone: the same bead turns around, from where it is.
        function test_caught() {
            blob.begin("right", 636, 120)
            blob.follow(536, 180, "down", true)
            still()
            const b = held()
            blob.retract()
            const deep = b.drop.y
            tryVerify(() => b.drop.y < deep - 10, 1000, "never went back")
            const was = b.drop
            blob.begin("right", 630, 182)
            verify(held() === b, "a second bead")
            compare(drawn().length, 1)
            for (const k of ["root", "x", "y", "r", "neck"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
            blob.follow(628, 190, "down", false)
            compare(blob.hint, "workspace-up")
            still()
            fuzzyCompare(bead(b).y, 190, 0.01)
            // as if this finger had pulled all of it.
            blob.follow(528, 190, "down", false)
            still()
            verify(b.drop.y > shape(112, true).y, "started over")
            blob.retract()
            tryVerify(() => !blob.active, 1000)
        }
        // a panel takes over: gone well before that has come far.
        function test_quick() {
            swipe(swipes[1])
            const start = Date.now()
            blob.retract(true)
            tryVerify(() => !blob.active, 1000)
            verify(Date.now() - start < 250, `${Date.now() - start}ms`)
        }
        // too far along the edge to be the same one.
        function test_not_caught() {
            swipe(swipes[1])
            const b = held()
            blob.retract()
            blob.begin("right", 636, 380)
            blob.follow(634, 374, "up", false)
            verify(held() !== b)
            compare(b.phase, "retracting")
        }
        // one bead, whatever it says: only the finger's own step may show at once.
        function test_turns_between_two_data() { return [{ tag: "at once", through: false }, { tag: "through undecided", through: true }] }
        function test_turns_between_two(d) {
            blob.begin("bottom", 320, 396)
            blob.follow(320, 326, "up", true)
            still()
            const b = held()
            compare(blob.hint, "overview")
            const go = (x, y, dir, full) => {
                const was = b.drop
                blob.follow(x, y, dir, full)
                for (const k of ["x", "y", "r"]) verify(Math.abs(b.drop[k] - was[k]) <= 6.6, `jumped: ${JSON.stringify([was, b.drop])}`)
                compare(b.drop.tear, was.tear)
                compare(held(), b)
                compare(drawn().length, 1)
                wait(8)
            }
            if (d.through) {
                go(314, 327, null, false)
                compare(blob.hint, "overview")
            }
            for (let x = d.through ? 308 : 314; x >= 240; x -= 6) go(x, 328, "left", x < 270)
            compare(blob.hint, "column-right")
            still()
            compare(sign(b).shown, 1)
            fuzzyCompare(bead(b).x, 242, 0.01)
        }
        function test_sign_ends_data() { return signs }
        function test_sign_ends(d) {
            blob.begin(d.zone, 320, 200)
            blob.follow(320 + d.dx, 200 + d.dy, d.dir, true)
            const b = held(), g = sign(b)
            still()
            const full = g.shown
            const seen = []
            // how far the glyph reaches from the middle of what shows, and how far that goes.
            const see = () => { if (b.drop) seen.push([g.shown, 12 * g.scale, Math.min(b.drop.r, b.drop.mark, b.drop.tip - b.drop.mark), b.drop.y]) }
            b.dropChanged.connect(see)
            blob.retract()
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(seen.some(s => s[0] > 0 && s[0] < full), "fades")
            for (const [opacity, reach, room, y] of seen) if (opacity > 0.06) verify(reach < room, `${opacity} ${reach} ${room} ${y}`)
            verify(!g.visible)
        }

        function test_bad_input() {
            ignoreWarning(/NavigationBlob: no zone top/)
            blob.begin("top", 100, 0)
            verify(!blob.active)
            blob.follow(10, 190, "up", true)
            verify(!blob.active)
        }

        function test_black_bezel_data() { return swipes }
        function test_black_bezel(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            backdrop.color = "black"
            try {
                swipe(d)
                // where its glyph is: its own middle can be behind the bezel.
                const b = held(), at = b.mapToItem(scene, b.drop.x, b.drop.mark)
                const shot = grabImage(scene)
                // outside the sign, scan across the free sides of the bead.
                for (const sign of [-1, 1]) {
                    let light = 0
                    for (let i = 23; i < 60; i++) {
                        const x = Math.round(at.x + (d.zone === "bottom" ? sign * i : 0))
                        const y = Math.round(at.y + (d.zone === "bottom" ? 0 : sign * i))
                        light = Math.max(light, shot.red(x, y))
                    }
                    verify(light >= 15, "bead vanished over black: " + light)
                }
            } finally { backdrop.color = "white" }
        }

        // the bead is the finger's: it moves in the same call, not a frame later.
        function test_no_lag_data() { return swipes }
        function test_no_lag(d) {
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.from.x, d.from.y, d.dir, false)
            still()
            const b = held(), along = d.zone === "bottom" ? "x" : "y"
            for (let i = 1; i <= 9; i++) {
                const at = Qt.point(d.from.x + (d.to.x - d.from.x) * i / 10, d.from.y + (d.to.y - d.from.y) * i / 10)
                blob.follow(at.x, at.y, d.dir, false)
                fuzzyCompare(bead(b)[along], at[along], 0.01)
                compare(b.drop.root, b.drop.x)
            }
        }

        // along the edge: the foot trails, whichever way; a stop, and it is under the head again.
        function slide(d, from, to, steps) {
            const b = held(), bottom = d.zone === "bottom"
            for (let i = 1; i <= steps; i++) {
                const a = from + (to - from) * i / steps
                blob.follow(bottom ? a : d.from.x, bottom ? d.from.y : a, null, false)
                const at = bead(b), want = Math.min(Math.max(a, 60), (bottom ? 640 : 400) - 60)
                fuzzyCompare(bottom ? at.x : at.y, want, 0.01, "the head is the finger's")
                wait(8)
                const s = b.drop
                for (let y = 0; y < s.tip - 1; y += 4) verify(Drops.dropField(s.x, y, s) < 0, `off the bezel at ${y}: ${JSON.stringify(s)}`)
            }
            return b
        }
        // how far its black goes along the bezel, each way on the output.
        function spread(b) {
            const out = { less: 0, more: 0 }
            for (const way of [-1, 1]) for (let i = 1; i < 300 && Drops.dropField(b.drop.x + way * i, 1, b.drop) < 0; i++) {
                const p = b.mapToItem(scene, b.drop.x + way * i, 1), c = b.mapToItem(scene, b.drop.x, 1)
                out[p.x + p.y < c.x + c.y ? "less" : "more"] = i
            }
            return out
        }
        function test_trails_data() {
            const out = []
            for (const zone of ["left", "right", "bottom"]) for (const deep of [20, 66, 200]) out.push({ tag: `${zone} ${deep}`, zone, deep })
            return out
        }
        function test_trails(d) {
            const bottom = d.zone === "bottom", most = bottom ? 640 : 400
            const s = { zone: d.zone, from: bottom ? Qt.point(100, 400 - d.deep) : Qt.point(d.zone === "left" ? d.deep : 640 - d.deep, 100) }
            // from the bezel, or it would show ahead of the finger until it had moved.
            blob.begin(d.zone, bottom ? 100 : s.from.x < 320 ? 4 : 636, bottom ? 396 : 100)
            blob.follow(s.from.x, s.from.y, null, false)
            still()
            const b = held(), rest = spread(b)
            fuzzyCompare(rest.less, rest.more, 1)
            slide(s, 100, 300, 16)
            let now = spread(b)
            verify(now.less > rest.less + 5 && Math.abs(now.more - rest.more) < (now.less - rest.less) / 2, `on: ${JSON.stringify([rest, now])}`)
            slide(s, 300, 100, 16)
            now = spread(b)
            verify(now.more > rest.more + 5 && Math.abs(now.less - rest.less) < (now.more - rest.more) / 2, `back: ${JSON.stringify([rest, now])}`)
            still()
            compare(JSON.stringify(spread(b)), JSON.stringify(rest))
            fuzzyCompare(b.drop.lean, 0, 0.01)
            // into both corners, and lifted in one while it still trails.
            slide(s, 100, most, 16)
            slide(s, most, 0, 16)
            blob.retract()
            tryVerify(() => !blob.active, 1000)
            compare(Design.Motion.active, 0)
        }
        // what the shader draws is launcher/droplet.ts's field, all of it: none cut off by the glass's own bounds.
        function test_drawn_data() { return test_plain_data() }
        function test_drawn(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            const bottom = d.zone === "bottom", mid = bottom ? Qt.point(320, 396) : Qt.point(d.zone === "left" ? 4 : 636, 200)
            blob.begin(d.zone, mid.x, mid.y)
            still()
            const b = held(), [depth, along, foot, seat] = b.children.filter(c => "grain" in c), glass = b.children.find(c => "pour" in c)
            for (const tall of [12, 16, 23, 35, 46, 80, 145]) for (const lag of [0, 20, 155, -20, -155]) {
                let lo = 0, hi = 400
                for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (Logic.beadShape(m, 0).tip < tall) lo = m; else hi = m }
                depth.snap(lo); seat.snap(0); foot.snap(along.position - lag)
                const s = b.drop, why = `${tall} tall, ${lag} behind`
                fuzzyCompare(s.tip, tall, 0.01)
                for (let x = s.x - 260; x <= s.x + 260; x += 1) for (const y of [0.5, 1.5, 2.5, 4, 8, s.tip + 1, s.tip + 3, s.tip + 5])
                    if (Drops.dropField(x, y, s) < 0) verify(x > glass.x && x < glass.x + glass.width && y < glass.height, `${why}: cut at ${x}, ${y}`)
                wait(40)
                const shot = grabImage(scene), dpr = scene.Window.window.devicePixelRatio
                for (let i = 2; i < (bottom ? 640 : 400) - 2; i += 2) for (let j = 1; j < tall + 8; j += 2) {
                    const p = bottom ? Qt.point(i, 400 - j) : Qt.point(d.zone === "left" ? j : 640 - j, i)
                    const px = Qt.point(Math.floor(p.x * dpr), Math.floor(p.y * dpr)), at = b.mapFromItem(scene, (px.x + 0.5) / dpr, (px.y + 0.5) / dpr)
                    const f = Drops.dropField(at.x, at.y, s), light = shot.red(px.x, px.y)
                    if (f < -1.5) verify(light < 128, `${why}: clear at ${at}, ${f}`)
                    if (f > 1.5) verify(light > 240, `${why}: loose at ${at}, ${f}`)
                }
            }
        }
        // nothing is drawn again once it is still, nor once it is gone.
        function test_idle_data() { return swipes }
        function test_idle(d) {
            swipe(d)
            tryCompare(held().drop, "lean", 0, 2000)
            wait(200)
            let was = scene.frames
            verify(was > 0)
            wait(400)
            compare(scene.frames, was, "still, it draws")
            blob.retract()
            tryVerify(() => !blob.active, 1000)
            wait(100)
            was = scene.frames
            wait(400)
            compare(scene.frames, was, "gone, it draws")
        }

        // a rotation is at once.
        function test_reset() {
            swipe(swipes[3])
            blob.reset()
            verify(!blob.active)
            compare(drawn().length, 0)
            compare(Design.Motion.active, 0)
            // nothing of it is left in the next.
            blob.begin("bottom", 300, 396)
            blob.follow(300, 392, "up", false)
            verify(!held().full)
        }

        function test_pixels_data() { return swipes }
        function test_pixels(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            swipe(d)
            const at = bead(held())
            let shot = grabImage(scene)
            // beside the glyph, if it has one.
            verify(shot.red(at.x, at.y + 26) < 40)
            // it takes only its own part of the edge.
            compare(shot.pixel(320, 20), "#ffffff")
            blob.retract()
            tryVerify(() => !blob.active, 1000)
            shot = grabImage(scene)
            compare(shot.pixel(at.x, at.y), "#ffffff")
        }
    }
}
