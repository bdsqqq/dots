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
    Primitives.NavigationBlob { id: blob }
    Item { id: late; Primitives.NavigationBlob { id: unsized } }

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
            blob.resisted = false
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
            // the glyph is past a fingertip, always as far.
            fuzzyCompare(Math.abs(at[inward] - d.to[inward]), 46, d.tag === "bottom up" ? 0.01 : 12)
            compare(b.drop.tear, 1)
            // it still waits to be told, and moves nothing.
            const was = JSON.stringify(b.drop)
            wait(300)
            compare(blob.phase, "held")
            compare(JSON.stringify(b.drop), was)
        }

        function test_ends_data() { return [].concat(...swipes.map(d => ["pop", "retract"].map(end => Object.assign({}, d, { tag: `${d.tag} ${end}`, end: end })))) }
        function test_ends(d) {
            swipe(d)
            const b = held(), along = b.drop.x
            // the finger had it off its neck already.
            compare(b.drop.tear, 1)
            const seen = []
            const see = () => { if (b.drop) seen.push(b.drop) }
            b.dropChanged.connect(see)
            blob[d.end]()
            compare(blob.phase, d.end === "pop" ? "popping" : "retracting")
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(!blob.visible)
            compare(blob.phase, "idle")
            compare(Design.Motion.active, 0)
            verify(seen.length > 3)
            const last = seen[seen.length - 1]
            if (d.end === "pop") {
                // torn off, where it was.
                compare(last.tear, 1)
                // the frame it is gone on is never drawn, so this is the one before: a tenth of it at most, and only shrinking.
                const peak = Math.max(...seen.map(s => s.r)), after = seen.slice(seen.findIndex(s => s.r === peak))
                verify(after.every((s, i) => i === 0 || s.r <= after[i - 1].r), "swelled again")
                verify(last.r < peak / 10, `${last.r} of ${peak}`)
                verify(seen.every(s => s.x === along))
            } else {
                // the neck takes it back, where it is.
                fuzzyCompare(last.tear, 0, 0.02)
                verify(seen.every((s, i) => i === 0 || s.tear <= seen[i - 1].tear), "torn off again")
                verify(seen.every(s => Math.abs(s.x - along) < 0.01))
                // the frame before it is gone: it goes in at speed.
                verify(Drops.dropField(last.x, 9, last) > 0, `left to vanish: ${JSON.stringify(seen.slice(-4))}`)
            }
        }

        function test_only_the_held_one_ends() {
            blob.pop()
            blob.retract()
            blob.follow(10, 10, "up", true)
            verify(!blob.active)
            swipe(swipes[0])
            blob.pop()
            const b = drawn()[0], x = b.drop.x
            blob.retract()
            blob.follow(24, 20, "up", false)
            compare(blob.phase, "popping")
            compare(b.drop.x, x)
        }

        function test_new_contact_data() { return [{ tag: "pop" }, { tag: "retract" }] }
        function test_new_contact(d) {
            swipe(swipes[0])
            const old = held()
            blob[d.tag]()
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

        // over before a frame of it was drawn.
        function test_same_tick_data() { return [{ tag: "pop" }, { tag: "retract" }] }
        function test_same_tick(d) {
            blob.begin("left", 4, 300)
            blob.follow(20, 200, "up", true)
            blob[d.tag]()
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
            // upright, in the bead, clear of the fingertip.
            const mid = g.mapToItem(scene, 12, 12)
            const top = g.mapToItem(scene, 12, 0)
            fuzzyCompare(top.x, mid.x, 0.01)
            fuzzyCompare(top.y, mid.y - 12 * g.scale, 0.01)
            for (const [x, y] of [[0, 0], [24, 0], [24, 24], [0, 24]]) {
                const p = g.mapToItem(b, x, y)
                verify(Drops.dropField(p.x, p.y, b.drop) < 0, "outside the bead")
            }
            const inward = d.zone === "bottom" ? finger.y - mid.y : Math.abs(finger.x - mid.x)
            fuzzyCompare(inward, 46, 0.01)
        }

        // undecided, or going nowhere: it shows, on the finger, and says nothing.
        function test_plain_data() { return [{ tag: "left", zone: "left" }, { tag: "right", zone: "right" }, { tag: "bottom", zone: "bottom" }] }
        function test_plain(d) {
            const at = i => d.zone === "bottom" ? Qt.point(320, 400 - i) : Qt.point(d.zone === "left" ? i : 640 - i, 200)
            blob.begin(d.zone, at(4).x, at(4).y)
            verify(blob.active)
            for (const i of [4, 7, 20, 60, 99]) {
                blob.follow(at(i).x, at(i).y, null, false)
                still()
                compare(blob.hint, "")
                verify(!sign(held()).visible)
                // launcher/droplet.ts dropBlob, of the finger as the launcher shows it.
                fuzzyCompare(held().drop.y, Drops.dropBlob(Logic.previewDepth(i)).y, i < 40 ? 0.02 : 0.01)
                compare(held().drop.tear, 0)
            }
            blob.follow(at(101).x, at(101).y, null, false)
            still()
            compare(held().drop.tear, 1)
            blob.follow(at(76).x, at(76).y, null, false)
            compare(held().torn, true)
            blob.follow(at(74).x, at(74).y, null, false)
            compare(held().torn, false)
        }
        // no wall: as far as the finger goes, all of it on the output.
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
                fuzzyCompare(inward, Math.min(Math.max(i + 46, 60), room - 60), 0.01)
                verify(c.x >= r && c.x <= 640 - r && c.y >= r && c.y <= 400 - r, `cut: ${c}`)
            }
        }
        // let go in a corner the moment it tears, it bursts at the top of its leap.
        function test_pop_in_corner_data() {
            return [].concat(...[
                { tag: "bottom, left end", zone: "bottom", from: Qt.point(40, 399), to: Qt.point(40, 374), dir: "up" },
                { tag: "bottom, right end", zone: "bottom", from: Qt.point(600, 399), to: Qt.point(600, 374), dir: "up" },
                { tag: "left, top", zone: "left", from: Qt.point(1, 50), to: Qt.point(1, 25), dir: "up" },
                { tag: "right, bottom", zone: "right", from: Qt.point(639, 350), to: Qt.point(639, 375), dir: "down" }
            ].map(d => [60, 144].map(hz => Object.assign({}, d, { tag: `${d.tag}, ${hz} Hz`, hz }))))
        }
        function test_pop_in_corner(d) {
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.to.x, d.to.y, d.dir, true)
            const b = held()
            blob.pop()
            // by hand and in one call: every frame of it, at any speed of this renderer.
            const springs = b.children.filter(c => "tuning" in c && "target" in c && c.target !== c.position).map(c => ({ c, s: { x: c.position, v: 0 } }))
            let most = 0
            for (let i = 0; i < d.hz && b.drop; i++) {
                const c = bead(b), r = b.drop.r, along = d.zone === "bottom" ? c.x : c.y
                most = Math.max(most, r)
                verify(along - r >= 0 && along + r <= (d.zone === "bottom" ? 640 : 400), `clipped in frame ${i}: ${along}, ${r}`)
                for (const k of springs) {
                    if (!b.drop) break
                    k.s = Logic.springStep(k.s, k.c.target, k.c.tuning.omega, k.c.tuning.zeta, 1 / d.hz)
                    k.c.position = k.s.x
                }
            }
            verify(most > 52, `never swelled: ${most}`)
            verify(!blob.active)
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

        // nowhere to go: on its neck, ever less, and never a pop.
        function test_resisted_data() { return swipes }
        function test_resisted(d) {
            const bottom = d.zone === "bottom", inward = d.tag === "bottom up"
            const unit = Qt.point(d.dir === "left" ? -1 : 0, d.dir === "up" ? -1 : d.dir === "down" ? 1 : 0)
            blob.resisted = true
            blob.begin(d.zone, d.from.x, d.from.y)
            const went = []
            for (let i = 0; i <= 240; i += 40) {
                blob.follow(d.from.x + unit.x * i, d.from.y + unit.y * i, d.dir, i > 50)
                still()
                compare(held().drop.tear, 0)
                went.push(inward ? held().drop.y : Math.abs(held().drop.x - held().turned(d.from).x))
            }
            const steps = went.slice(1).map((v, i) => v - went[i])
            // the finger's own for 100px, and ever less after.
            verify(steps.slice(3).every((v, i) => v > 0 && v < 40 && v <= steps[i + 2] + 0.01), JSON.stringify(steps))
            const b = held(), rest = b.drop, seen = [], way = Math.sign(b.turned(b.finger).x - b.turned(d.from).x)
            const see = () => { if (b.drop) seen.push(b.drop) }
            b.dropChanged.connect(see)
            // even told that it worked.
            blob.pop()
            compare(blob.phase, "bumping")
            const start = Date.now()
            tryVerify(() => !blob.active, 1000)
            const took = Date.now() - start
            b.dropChanged.disconnect(see)
            verify(took < 800, `slow: ${took}`)
            verify(seen.every(s => s.tear === 0 && s.r <= 51.01), "popped")
            const on = Math.max(...seen.map(s => inward ? s.y - rest.y : (s.x - rest.x) * way))
            verify(on > 2 && on < 30, `no bump: ${on}`)
            compare(Design.Motion.active, 0)
        }
        // found out only after the lift.
        function test_late_bump_data() { return swipes }
        function test_late_bump(d) {
            swipe(d)
            const b = held(), seen = []
            compare(b.drop.tear, 1)
            const see = () => { if (b.drop) seen.push(b.drop) }
            b.dropChanged.connect(see)
            blob.bump()
            blob.retract()
            compare(blob.phase, "bumping")
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            fuzzyCompare(seen[seen.length - 1].tear, 0, 0.02)
            verify(seen.every((s, i) => s.r <= 51.01 && (i === 0 || s.tear <= seen[i - 1].tear)), "popped")
            blob.bump()
            verify(!blob.active)
        }
        // the topology may change under a held finger.
        function test_resisted_changes() {
            swipe(swipes[1])
            const b = held()
            for (const on of [true, false, true]) {
                const was = b.drop
                blob.resisted = on
                blob.follow(616, 240, "down", true)
                for (const k of ["x", "y", "r"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
                still()
                compare(b.drop.tear, on ? 0 : 1)
            }
        }
        // the window gets its size only once it maps.
        function test_unsized() {
            late.width = late.height = 0
            unsized.begin("right", 340, 120)
            unsized.follow(340, 124, "down", false)
            late.width = 640
            late.height = 400
            unsized.follow(340, 130, "down", false)
            wait(600)
            const b = unsized.children.find(c => c.phase === "held"), at = b.mapToItem(late, b.drop.x, b.drop.y)
            verify(Math.abs(at.x - 294) < 1 && Math.abs(at.y - 130) < 1, `${at}`)
            unsized.reset()
        }

        // glass at its far side, of what is really there; black by the bezel.
        function test_glass_data() { return swipes }
        function test_glass(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            const bottom = d.zone === "bottom"
            painting.visible = true
            blob.backdrop = seen
            swipe(d)
            const b = held(), at = bead(b), into = bottom ? Qt.point(0, -1) : Qt.point(d.zone === "left" ? 1 : -1, 0)
            const spot = (far, side) => Qt.point(Math.round(at.x + into.x * far + (bottom ? side : 0)), Math.round(at.y + into.y * far + (bottom ? 0 : side)))
            const read = (shot, far, side) => { const p = spot(far, side); return shot.pixel(p.x, p.y) }
            // which of the four it is, however dark.
            const name = c => {
                const most = Math.max(c.r, c.g, c.b)
                verify(most > 0.12, `black: ${c}`)
                return [c.r, c.g, c.b].map(v => v > most * 0.6 ? 1 : 0).join("")
            }
            const painted = p => p.y < painting.cross.y ? p.x < painting.cross.x ? "100" : "010" : p.x < painting.cross.x ? "001" : "110"
            // inside the bevel it shows what is under it, each way up.
            painting.cross = spot(21, 0)
            wait(50)
            let shot = grabImage(scene)
            const all = new Set()
            for (const far of [14, 28]) for (const side of [-20, 20]) {
                all.add(painted(spot(far, side)))
                compare(name(read(shot, far, side)), painted(spot(far, side)), `${far}, ${side}`)
            }
            compare(all.size, 4)
            // in the bevel, what is further in: a lens, not a window.
            const rim = b.drop.r - 4
            painting.cross = spot(rim - 1.5, 0)
            wait(50)
            shot = grabImage(scene)
            for (const side of [-6, 6]) {
                verify(painted(spot(rim, side)) !== painted(spot(rim - 8, side)))
                compare(name(read(shot, rim, side)), painted(spot(rim - 8, side)), `unbent, ${side}`)
            }
            const near = read(shot, -36, 8)
            verify(near.r + near.g + near.b < 0.1, `not the bezel's: ${near}`)
            // it follows, and without one it is black.
            painting.visible = false
            wait(50)
            shot = grabImage(scene)
            const white = read(shot, 28, 8)
            verify(Math.min(white.r, white.g, white.b) > 0.1, `frozen: ${white}`)
            blob.backdrop = null
            still()
            shot = grabImage(scene)
            compare(read(shot, 28, 8), "#000000")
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
            blob.follow(630, 180, "down", true)
            still()
            const b = held()
            blob.retract()
            const deep = b.drop.y
            tryVerify(() => b.drop.y < deep - 20, 1000, "never went back")
            const was = b.drop
            blob.begin("right", 630, 182)
            verify(held() === b, "a second bead")
            compare(drawn().length, 1)
            for (const k of ["root", "x", "y", "r", "neck", "tear"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
            blob.follow(628, 190, "down", false)
            compare(blob.hint, "workspace-up")
            still()
            fuzzyCompare(bead(b).y, 190, 0.01)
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
                for (const k of ["x", "y", "r"]) verify(Math.abs(b.drop[k] - was[k]) <= 6.1, `jumped: ${JSON.stringify([was, b.drop])}`)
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
        function test_sign_ends_data() {
            return [].concat(...signs.map(d => ["pop", "retract"].map(end => Object.assign({}, d, { tag: `${d.tag} ${end}`, end: end }))))
        }
        function test_sign_ends(d) {
            blob.begin(d.zone, 320, 200)
            blob.follow(320 + d.dx, 200 + d.dy, d.dir, true)
            const b = held(), g = sign(b)
            still()
            const full = g.shown
            const seen = []
            // how far the glyph reaches from the middle of what shows, and how far that goes.
            const see = () => { if (b.drop) seen.push([g.shown, 12 * g.scale, Math.min(b.drop.r, (b.drop.y + b.drop.r) / 2), b.drop.y]) }
            b.dropChanged.connect(see)
            blob[d.end]()
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(seen.some(s => s[0] > 0 && s[0] < full), "fades")
            for (const [opacity, reach, room, y] of seen) if (opacity > 0.01) verify(reach < room, `${opacity} ${reach} ${room} ${y}`)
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
                const at = bead(held())
                const shot = grabImage(scene)
                // outside the sign, scan across the free sides of the bead.
                for (const sign of [-1, 1]) {
                    let light = 0
                    for (let i = 23; i < 60; i++) {
                        const x = Math.round(at.x + (d.zone === "bottom" ? sign * i : 0))
                        const y = Math.round(at.y + (d.zone === "bottom" ? 0 : sign * i))
                        light = Math.max(light, shot.red(x, y))
                    }
                    verify(light >= 18, "bead vanished over black: " + light)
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
                fuzzyCompare(b.deep, b.turned(at).y + 46, 0.01)
            }
        }
        // the launcher's spring and neck: off within a few frames, and back on it as fast.
        function test_snap_data() { return swipes }
        function test_snap(d) {
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.to.x, d.to.y, d.dir, false)
            still()
            const b = held()
            compare(b.drop.tear, d.tag === "bottom up" ? 1 : 0)
            for (const full of [true, false, true]) {
                const was = b.drop
                blob.follow(d.to.x, d.to.y, d.dir, full)
                for (const k of ["x", "y", "r", "neck"]) fuzzyCompare(b.drop[k], was[k], 0.01, "jumped")
                still()
                compare(b.drop.tear, full || d.tag === "bottom up" ? 1 : 0)
                compare(sign(b).shown > 0, full || b.drop.tear === 0)
            }
            const run = hz => { let s = { x: 0, v: 0 }, t = 0; while (Drops.dropShape(100, s.x, 0, 0, 0, 0).tear < 1 && t < 1) { s = Logic.springStep(s, 1, Design.Theme.t.fluidDroplet.omega, Design.Theme.t.fluidDroplet.zeta, 1 / hz); t += 1 / hz } return t }
            for (const hz of [60, 144]) verify(run(hz) < 0.12, `${run(hz)}`)
        }

        // only the caller's word ends it, torn off or not; and a rotation is at once.
        function test_reset_torn() {
            swipe(swipes[3])
            compare(held().drop.tear, 1)
            blob.reset()
            verify(!blob.active)
            compare(drawn().length, 0)
            compare(Design.Motion.active, 0)
            // nothing of it is left in the next.
            blob.begin("bottom", 300, 396)
            blob.follow(300, 392, "up", false)
            compare(held().drop.tear, 0)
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
            blob.pop()
            tryVerify(() => !blob.active, 1000)
            shot = grabImage(scene)
            compare(shot.pixel(at.x, at.y), "#ffffff")
        }
    }
}
