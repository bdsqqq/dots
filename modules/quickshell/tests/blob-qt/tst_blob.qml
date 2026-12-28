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
        function still() { tryVerify(() => Design.Motion.active === 0, 2000) }
        function swipe(d) {
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.to.x, d.to.y, d.dir, 1)
            still()
        }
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
            // it shows past a fingertip.
            verify(Math.abs(at[inward] - d.from[inward]) + b.drop.r > 20 + Math.abs(d.to[inward] - d.from[inward]))
            // the foot trails.
            const foot = b.mapToItem(scene, b.drop.root, 0)
            verify((foot[along] - at[along]) * (d.from[along] - d.to[along]) > 0)
            // all the way there it still waits to be told, and costs nothing.
            const was = JSON.stringify(b.drop)
            wait(300)
            compare(blob.phase, "held")
            compare(JSON.stringify(b.drop), was)
            compare(Design.Motion.active, 0)
        }

        function test_ends_data() { return [].concat(...swipes.map(d => ["pop", "retract"].map(end => Object.assign({}, d, { tag: `${d.tag} ${end}`, end: end })))) }
        function test_ends(d) {
            swipe(d)
            const b = held(), foot = b.drop.root, along = b.drop.x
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
                // the neck takes it back, to its foot.
                compare(last.tear, 0)
                verify(seen.every((s, i) => i === 0 || s.tear <= seen[i - 1].tear), "torn off again")
                verify(seen.every(s => Math.abs(s.root - foot) < 0.01))
                fuzzyCompare(last.x, foot, 3)
                verify(Drops.dropField(last.x, 3, last) > 0, "nothing of it left to vanish")
            }
        }

        function test_only_the_held_one_ends() {
            blob.pop()
            blob.retract()
            blob.follow(10, 10, "up", 1)
            verify(!blob.active)
            swipe(swipes[0])
            blob.pop()
            const b = drawn()[0], x = b.drop.x
            blob.retract()
            blob.follow(24, 20, "up", 0)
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
            compare(drawn().length, 1)
            blob.follow(320, 380, "up", 0.2)
            verify(held() !== old)
            compare(drawn().length, 2)
            compare(blob.phase, "held")
            compare(bead(held()).x, 320)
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
            blob.follow(634, 230, "down", 0.5)
            compare(held().zone, "right")
        }

        // over before a frame of it was drawn.
        function test_same_tick_data() { return [{ tag: "pop" }, { tag: "retract" }] }
        function test_same_tick(d) {
            blob.begin("left", 4, 300)
            blob.follow(20, 200, "up", 1)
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
            blob.follow(finger.x, finger.y, d.dir, 0)
            const b = held(), g = sign(b)
            still()
            verify(g.visible)
            compare(blob.hint, d.hint)
            // even at the smallest, all of it is in the bead, upright and clear of the fingertip.
            // a bulge still half behind the bezel has it in the middle of what shows.
            const mid = g.mapToItem(scene, 12, 12), at = b.mapToItem(scene, b.drop.x, Math.max(b.drop.y, (b.drop.y + b.drop.r) / 2))
            fuzzyCompare(mid.x, at.x, 0.01)
            fuzzyCompare(mid.y, at.y, 0.01)
            const top = g.mapToItem(scene, 12, 0)
            fuzzyCompare(top.x, mid.x, 0.01)
            fuzzyCompare(top.y, mid.y - 12 * g.scale, 0.01)
            verify(12 * Math.SQRT2 * g.scale < b.drop.r)
            const inward = d.zone === "bottom" ? finger.y - mid.y : Math.abs(finger.x - mid.x)
            verify(inward - 12 * g.scale > (d.hint === "overview" ? 20 : 24), `${inward}`)
            const was = JSON.stringify([b.drop, g.shown])
            wait(200)
            compare(JSON.stringify([b.drop, g.shown]), was)
            compare(Design.Motion.active, 0)
        }

        // a panel follows its finger, and until there is a direction it may be one's.
        function test_nothing_data() {
            return [
                { tag: "right, a tap", zone: "right" }, { tag: "left, a tap", zone: "left" }, { tag: "bottom, a tap", zone: "bottom" },
                { tag: "right, inward", zone: "right", dir: "left", dx: -1, dy: 0 },
                { tag: "right, inward and steep", zone: "right", dir: "left", dx: -1, dy: 0.8 },
                { tag: "right, outward", zone: "right", dir: "right", dx: 0.1, dy: 0 },
                { tag: "left, inward", zone: "left", dir: "right", dx: 1, dy: 0 },
                { tag: "bottom, outward", zone: "bottom", dir: "down", dx: 0, dy: 0.1 }
            ]
        }
        function test_nothing(d) {
            const from = d.zone === "bottom" ? Qt.point(320, 396) : Qt.point(d.zone === "left" ? 4 : 636, 200)
            const shaded = scene.GraphicsInfo.api !== GraphicsInfo.Software
            for (const end of ["pop", "retract"]) {
                blob.begin(d.zone, from.x, from.y)
                for (let i = 0; i <= 200; i += 10) {
                    blob.follow(from.x + (d.dx ?? 0) * i, from.y + (d.dy ?? 0) * i, i < 12 ? null : d.dir ?? null, Math.min(i / 33, 1))
                    compare(blob.active, false)
                    compare(blob.phase, "idle")
                    compare(blob.hint, "")
                    compare(drawn().length, 0)
                    compare(Design.Motion.active, 0)
                }
                if (shaded) {
                    const shot = grabImage(scene)
                    for (let x = 1; x < scene.width; x += 13) for (let y = 1; y < scene.height; y += 13) compare(shot.pixel(x, y), "#ffffff")
                }
                blob[end]()
                verify(!blob.active)
            }
        }
        // one contact: a panel pulled in and held, then down for the workspace above.
        // as Navigation.qml has it: `begin` where the finger turned, deep in the output.
        function test_turns_to_navigation_data() { return [30, 114, 300, 520].map(deep => ({ tag: `${deep} deep`, deep: deep })) }
        function test_turns_to_navigation(d) {
            const x = scene.width - d.deep
            blob.begin("right", x, 120)
            verify(!blob.active)
            blob.follow(x, 124, "down", 0.08)
            const b = held(), g = sign(b)
            const check = () => {
                if (blob.phase !== "held") return
                compare(blob.hint, "workspace-up")
                compare(g.shown, 1)
                // by its edge, however deep the finger.
                verify(b.drop.y + b.drop.r < 200, `a long neck: ${b.drop.y}`)
            }
            check()
            b.dropChanged.connect(check)
            for (let i = 8; i <= 48; i += 8) {
                blob.follow(x, 120 + i, "down", i / 50)
                wait(8)
            }
            still()
            compare(b.drop.tear, 0)
            blob.follow(x, 170, "down", 1)
            still()
            b.dropChanged.disconnect(check)
            compare(b.drop.tear, 1)
            verify(held() === b)
            blob.pop()
            compare(blob.phase, "popping")
            tryVerify(() => !blob.active, 1000)
        }
        // wherever the finger goes: the glyph clear of it, the bead on the output and by its edge.
        function test_bounds_data() {
            return [].concat(...["left", "right", "bottom"].map(zone => [false, true].map(resisted => ({ tag: zone + (resisted ? " resisted" : ""), zone, resisted }))))
        }
        function test_bounds(d) {
            const span = d.zone === "bottom" ? 640 : 400
            for (const from of [30, 130, span / 2, span - 130, span - 30]) for (const dir of d.zone === "bottom" ? ["left", "right", "up"] : ["up", "down"])
                bounds({ zone: d.zone, resisted: d.resisted, from, dir })
        }
        function bounds(d) {
            blob.resisted = d.resisted
            const bottom = d.zone === "bottom", dir = d.dir === "up" || d.dir === "left" ? -1 : 1
            for (const deep of [4, 40, 80, 120, 160, 300]) for (const travel of [4, 30, 50, 100, 180]) {
                const inward = d.dir === "up" && bottom
                const along = d.from + (inward ? 0 : dir * travel), into = deep + (inward ? travel : 0)
                if (along < 0 || along > (bottom ? 640 : 400) || into > (bottom ? 400 : 640)) continue
                const at = (a, i) => bottom ? Qt.point(a, 400 - i) : Qt.point(d.zone === "left" ? i : 640 - i, a)
                const from = at(d.from, deep), to = at(along, into)
                blob.reset()
                blob.begin(d.zone, from.x, from.y)
                blob.follow(to.x, to.y, d.dir, Math.min(travel / 50, 1))
                // at rest, without the wait.
                for (const c of held().children) if ("tuning" in c && "target" in c) c.snap(c.target)
                const b = held(), mid = sign(b).mapToItem(scene, 12, 12), c = bead(b), r = b.drop.r, where = `${deep} deep, ${travel} on, ${d.dir} from ${d.from}: ${mid} for ${to}`
                verify(Math.hypot(mid.x - to.x, mid.y - to.y) > 36, "under the finger, " + where)
                for (const [v, most] of [[mid.x, 640], [mid.y, 400]]) verify(v > 17 && v < most - 17, "glyph off the output, " + where)
                verify(bottom ? c.x - r >= 0 && c.x + r <= 640 : c.y - r >= 0 && c.y + r <= 400, "bead off the output, " + where)
                verify(b.drop.y + r < 200, "too long, " + where)
            }
        }
        // off its line, all the way: the side with room by where it lands has none by the finger.
        function test_far_diagonal_data() {
            return [
                { tag: "left down", zone: "left", dir: "down", from: Qt.point(4, 60), to: Qt.point(90, 343) },
                { tag: "left up", zone: "left", dir: "up", from: Qt.point(4, 340), to: Qt.point(90, 57) },
                { tag: "right down", zone: "right", dir: "down", from: Qt.point(636, 60), to: Qt.point(550, 343) },
                { tag: "bottom left", zone: "bottom", dir: "left", from: Qt.point(580, 396), to: Qt.point(57, 310) }
            ]
        }
        function test_far_diagonal(d) {
            const clear = (steps, how) => {
                blob.reset()
                blob.begin(d.zone, d.from.x, d.from.y)
                for (let i = 1; i <= steps; i++) blob.follow(d.from.x + (d.to.x - d.from.x) * i / steps, d.from.y + (d.to.y - d.from.y) * i / steps, d.dir, Math.min(i * 6 / steps, 1))
                if (how === "late") blob.resisted = true
                for (const c of held().children) if ("tuning" in c && "target" in c) c.snap(c.target)
                const mid = sign(held()).mapToItem(scene, 12, 12)
                verify(Math.hypot(mid.x - d.to.x, mid.y - d.to.y) > 36, `under the finger, ${how} in ${steps}: ${mid}`)
            }
            blob.resisted = true
            clear(1, "at once")
            clear(40, "along")
            blob.resisted = false
            clear(40, "late")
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
            blob.follow(d.to.x, d.to.y, d.dir, 1)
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
            verify(most > 55, `never swelled: ${most}`)
            verify(!blob.active)
        }
        // past the tear each px of finger brings less than the last.
        function test_compresses() {
            blob.begin("bottom", 320, 396)
            blob.follow(320, 346, "up", 1)
            still()
            const b = held(), ys = []
            for (let y = 346; y >= 46; y -= 50) { blob.follow(320, y, "up", 1); ys.push(b.drop.y) }
            const steps = ys.slice(1).map((y, i) => y - ys[i])
            verify(steps.every((v, i) => v > 0 && v < 12 && (i === 0 || v < steps[i - 1])), JSON.stringify(steps))
        }
        // a wobble is no decision: the same bead, saying the same, but letting go does nothing.
        function test_wobble_data() { return swipes }
        function test_wobble(d) {
            swipe(d)
            const b = held(), was = blob.hint, along = b.drop.x
            for (let i = 0; i < 6; i++) {
                blob.follow(d.to.x, d.to.y, i % 2 ? d.dir : null, i % 2 ? 1 : 0)
                verify(held() === b)
                compare(blob.hint, was)
                compare(sign(b).shown, 1)
                fuzzyCompare(b.drop.x, along, 0.01)
                still()
                compare(b.drop.tear, i % 2)
            }
        }

        // nowhere to go: on its neck, ever less, and never a pop.
        function test_resisted_data() { return swipes }
        function test_resisted(d) {
            const bottom = d.zone === "bottom", inward = d.tag === "bottom up"
            const unit = Qt.point(d.dir === "left" ? -1 : 0, d.dir === "up" ? -1 : d.dir === "down" ? 1 : 0)
            blob.resisted = true
            blob.begin(d.zone, d.from.x, d.from.y)
            const went = []
            for (let i = 0; i <= 120; i += 20) {
                blob.follow(d.from.x + unit.x * i, d.from.y + unit.y * i, d.dir, Math.min(i / 50, 1))
                const b = held()
                compare(b.drop.tear, 0)
                went.push(inward ? b.depth : Math.abs(b.base - b.turned(d.from).x))
            }
            const steps = went.slice(1).map((v, i) => v - went[i])
            verify(steps.every((v, i) => v > 0 && v < 14 && (i === 0 || v <= steps[i - 1] + 0.01)), JSON.stringify(steps))
            still()
            const b = held(), rest = b.drop, way = b.heading, seen = []
            compare(b.drop.tear, 0)
            verify(b.drop.neck > 0.7 * b.drop.r, "thin")
            const see = () => { if (b.drop) seen.push(b.drop) }
            b.dropChanged.connect(see)
            // even told that it worked.
            blob.pop()
            compare(blob.phase, "bumping")
            const start = Date.now()
            tryVerify(() => !blob.active, 1000)
            const took = Date.now() - start
            b.dropChanged.disconnect(see)
            verify(took < 600, `slow: ${took}`)
            verify(seen.every(s => s.tear === 0 && s.r <= 51.01), "popped")
            const on = Math.max(...seen.map(s => inward ? s.y - rest.y : (s.x - rest.x) * way))
            verify(on > 2 && on < 16, `no bump: ${on}`)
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
            compare(seen[seen.length - 1].tear, 0)
            verify(seen.every((s, i) => s.r <= 54 && (i === 0 || s.tear <= seen[i - 1].tear)), "popped")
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
                for (const k of ["x", "y", "r"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
                blob.follow(616, 240, "down", 1)
                for (const k of ["x", "y", "r"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
                still()
                compare(b.drop.tear, on ? 0 : 1)
            }
        }
        // the window gets its size only once it maps.
        function test_unsized() {
            late.width = late.height = 0
            unsized.begin("right", 340, 120)
            unsized.follow(340, 124, "down", 0.1)
            late.width = 640
            late.height = 400
            unsized.follow(340, 130, "down", 0.2)
            still()
            const b = unsized.children.find(c => c.phase === "held"), at = b.mapToItem(late, b.drop.x, b.drop.y)
            verify(at.x > 480 && at.x < 600 && at.y > 100 && at.y < 220, `${at}`)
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
                verify(most > 0.25, `black: ${c}`)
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
            painting.cross = spot(41, 0)
            wait(50)
            shot = grabImage(scene)
            for (const side of [-6, 6]) {
                verify(painted(spot(45, side)) !== painted(spot(37, side)))
                compare(name(read(shot, 45, side)), painted(spot(37, side)), `unbent, ${side}`)
            }
            const near = read(shot, -36, 8)
            verify(near.r + near.g + near.b < 0.1, `not the bezel's: ${near}`)
            // it follows, and without one it is black.
            painting.visible = false
            wait(50)
            shot = grabImage(scene)
            verify(read(shot, 28, 8).g > 0.3, "frozen")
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
        // and the other way: the bead is the edge's again, and doesn't come along.
        function test_turns_from_navigation_data() {
            return [{ tag: "inward", zone: "right", dir: "left" }, { tag: "left edge, inward", zone: "left", dir: "right" }]
        }
        function test_turns_from_navigation(d) {
            const x = d.zone === "right" ? 636 : 4, inward = d.zone === "right" ? -1 : 1
            blob.begin(d.zone, x, 120)
            blob.follow(x, 180, "down", 1)
            still()
            const b = held(), deep = b.drop.y, along = b.drop.x
            const seen = []
            const see = () => { if (b.drop) seen.push(b.drop) }
            b.dropChanged.connect(see)
            for (let i = 1; i <= 10; i++) {
                blob.follow(x + inward * i * 9, 180, d.dir, 1)
                compare(blob.hint, "")
                verify(!sign(b).visible)
                verify(!held())
                compare(drawn().length, 1)
            }
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(seen.length > 3)
            // but for the last of its leap off the neck.
            verify(seen.every(s => s.y <= deep + 1 && Math.abs(s.x - along) < 73), "it followed the panel")
            // the same finger may still change its mind.
            blob.follow(x, 240, "down", 1)
            compare(blob.phase, "held")
            compare(drawn().length, 1)
        }
        // sooner than it is gone: the same bead turns around, from where it is.
        function test_caught() {
            blob.begin("right", 636, 120)
            blob.follow(630, 180, "down", 1)
            still()
            const b = held()
            blob.follow(618, 182, "left", 0)
            compare(b.phase, "retracting")
            const deep = b.drop.y
            tryVerify(() => b.drop.y < deep - 20, 1000, "never went back")
            const was = b.drop
            blob.follow(616, 190, "down", 0.2)
            verify(held() === b, "a second bead")
            compare(drawn().length, 1)
            compare(blob.hint, "workspace-up")
            for (const k of ["root", "x", "y", "r", "neck", "tear"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
            // and again, still leaning.
            blob.retract()
            for (const k of ["root", "x", "y", "r", "neck", "tear"]) fuzzyCompare(b.drop[k], was[k], 0.01, k)
            tryVerify(() => !blob.active, 1000)
        }
        // and let go at once, against nothing: it is still on its way out as it bumps.
        function test_caught_bumps() {
            blob.begin("right", 636, 120)
            blob.follow(630, 180, "down", 1)
            still()
            const b = held()
            blob.retract()
            tryVerify(() => b.drop.y < 60, 1000, "never went back")
            blob.begin("right", 630, 184)
            blob.resisted = true
            blob.follow(630, 190, "down", 0.2)
            verify(held() === b, "a second bead")
            const out = b.children.find(c => "returning" in c || "tuning" in c && "target" in c && c.active && c.target === 1)
            blob.bump()
            // there before the bump has turned around.
            out.rested(1)
            compare(blob.phase, "bumping")
            const seen = []
            const see = () => { if (b.drop) seen.push(b.drop.y) }
            b.dropChanged.connect(see)
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(seen[seen.length - 1] < 0, `gone in the open: ${seen[seen.length - 1]}`)
        }
        // too far along the edge to be the same one.
        function test_not_caught() {
            swipe(swipes[1])
            const b = held()
            blob.retract()
            blob.begin("right", 636, 380)
            blob.follow(634, 374, "up", 0.1)
            verify(held() !== b)
            compare(b.phase, "retracting")
        }
        // all of the bottom is navigation: one bead, whatever it says.
        function test_turns_between_two_data() { return [{ tag: "at once", through: false }, { tag: "through undecided", through: true }] }
        function test_turns_between_two(d) {
            blob.begin("bottom", 320, 396)
            blob.follow(320, 326, "up", 1)
            still()
            const b = held(), g = sign(b)
            compare(blob.hint, "overview")
            const deep = b.drop.y
            const seen = []
            const see = () => seen.push([b.drop.y, g.mapToItem(scene, 12, 12), bead(b)])
            see()
            b.dropChanged.connect(see)
            // no time passes in a call, so whatever changes there is a jump: only
            // the finger's own step may.
            let last = null
            const go = (x, y, dir, progress) => {
                const was = b.drop, turn = last !== dir
                blob.follow(x, y, dir, progress)
                last = dir
                const step = turn ? 0.01 : 46 * 6 / 80 + 0.01
                verify(Math.abs(b.drop.y - was.y) <= step && Math.abs(b.drop.r - was.r) <= step && Math.abs(b.drop.neck - was.neck) <= step * 2 && b.drop.tear === was.tear, `jumped: ${JSON.stringify([was, b.drop])}`)
            }
            if (d.through) {
                go(312, 327, null, 0)
                compare(blob.hint, "overview")
                verify(g.visible)
                compare(held(), b)
                wait(30)
            }
            for (let x = 306; x >= 240; x -= 6) {
                go(x, 328, "left", Math.min((320 - x) / 80, 1))
                compare(blob.hint, "column-right")
                wait(8)
            }
            still()
            b.dropChanged.disconnect(see)
            compare(held(), b)
            compare(drawn().length, 1)
            for (const [y, glyph, at] of seen) {
                // its leap and its first direction's depth are given back, no more.
                verify(y > deep - 40, `back to the edge: ${y} from ${deep}`)
                fuzzyCompare(glyph.x, at.x, 0.01)
                fuzzyCompare(glyph.y, at.y, 0.01)
            }
            compare(g.shown, 1)
        }
        function test_sign_ends_data() {
            return [].concat(...signs.map(d => ["pop", "retract"].map(end => Object.assign({}, d, { tag: `${d.tag} ${end}`, end: end }))))
        }
        function test_sign_ends(d) {
            blob.begin(d.zone, 320, 200)
            blob.follow(320 + d.dx, 200 + d.dy, d.dir, 1)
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
            blob.follow(10, 190, "up", 1)
            verify(!blob.active)
            blob.begin("left", 4, 200)
            blob.follow(10, 180, "up", NaN)
            compare(held().progress, 0)
            blob.follow(10, 180, "up", 7)
            compare(held().progress, 1)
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

        // the first frame of a barely decided swipe, before any spring has run.
        function test_first_intent_data() { return signs }
        function test_first_intent(d) {
            const from = d.zone === "bottom" ? Qt.point(320, 396) : Qt.point(d.zone === "left" ? 4 : 636, 200)
            blob.begin(d.zone, from.x, from.y)
            blob.follow(from.x + Math.sign(d.dx) * 3, from.y + Math.sign(d.dy) * 3, d.dir, 0.05)
            const b = held(), g = sign(b)
            verify(b.drop.y + b.drop.r > 60, "no body")
            verify(b.drop.neck > 40, "thin")
            compare(g.shown, 1)
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) return
            const shot = grabImage(scene), mid = g.mapToItem(scene, 12, 12)
            let light = 0
            for (let x = -14; x <= 14; x++) for (let y = -14; y <= 14; y++) {
                light = Math.max(light, shot.red(Math.round(mid.x + x), Math.round(mid.y + y)))
            }
            verify(light > 180, `unreadable: ${light}`)
        }

        // the bead is the finger's: it moves in the same call, not a frame later.
        function test_no_lag_data() { return swipes }
        function test_no_lag(d) {
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.from.x, d.from.y, d.dir, 0)
            still()
            const b = held(), along = d.zone === "bottom" ? "x" : "y"
            let y = b.drop.y
            for (let i = 1; i <= 9; i++) {
                const x = d.from.x + (d.to.x - d.from.x) * i / 10
                blob.follow(x, d.from.y + (d.to.y - d.from.y) * i / 10, d.dir, i / 10)
                fuzzyCompare(bead(b)[along], d.from[along] + (d.to[along] - d.from[along]) * i / 10, 0.01)
                verify(b.drop.y > y, `stood still at ${i}`)
                y = b.drop.y
                compare(Design.Motion.active, 0)
            }
        }

        // the launcher's neck: over half as wide as the bead till it goes, and then it goes.
        function test_snap_data() { return swipes }
        function test_snap(d) {
            const shaded = scene.GraphicsInfo.api !== GraphicsInfo.Software
            blob.begin(d.zone, d.from.x, d.from.y)
            blob.follow(d.to.x, d.to.y, d.dir, 0.98)
            still()
            const b = held()
            compare(b.drop.tear, 0)
            // half the width of the black, `y` px in from the edge.
            const wide = y => {
                let n = 0
                for (let x = -90; x <= 90; x++) if (Drops.dropField((b.drop.root + b.drop.x) / 2 + x, y, b.drop) < 0) n++
                return n / 2
            }
            const waist = () => { let least = 99; for (let y = 1; y < b.drop.y; y += 2) least = Math.min(least, wide(y)); return least }
            verify(waist() > 0.5 * b.drop.r, `thin neck: ${waist()}`)
            const springs = b.children.filter(c => "tuning" in c && "target" in c), targets = springs.map(c => c.target)
            const live = []
            blob.follow(d.to.x, d.to.y, d.dir, 1)
            const snap = springs.find((c, i) => c.target !== targets[i])
            const see = () => live.push([snap.position, snap.velocity])
            // set after the position, so both are the same frame's.
            snap.velocityChanged.connect(see)
            still()
            snap.velocityChanged.disconnect(see)
            compare(blob.phase, "held")
            compare(b.drop.tear, 1)
            compare(waist(), 0)
            // the spring's own time, at any refresh rate: neither the frames it takes
            // here nor how long this renderer takes over them.
            const run = hz => {
                const path = []
                for (let s = { x: 0, v: 0 }, t = 0; t < 0.5; t += 1 / hz) path.push(s = Logic.springStep(s, 1, snap.tuning.omega, snap.tuning.zeta, 1 / hz))
                return path
            }
            for (const hz of [60, 144, 165, 240]) {
                const path = run(hz), off = path.findIndex(s => Drops.dropShape(100, s.x, 0, 0, 0, 0).tear === 1)
                // the frame before the one that has it off, or a slow rate would count its wait.
                verify(off >= 0 && off / hz < 0.05, `not a snap at ${hz} Hz: ${off / hz}s`)
                verify(path.slice(off).every(s => Drops.dropShape(100, s.x, 0, 0, 0, 0).tear === 1), `rejoins at ${hz} Hz`)
                verify(Math.max(...path.map(s => s.x)) > 1.1, `no leap at ${hz} Hz`)
            }
            // and that is the spring that ran.
            const fine = run(960)
            verify(live.length > 1)
            for (const [x, v] of live) verify(fine.some(s => Math.abs(s.x - x) + Math.abs(s.v - v) / snap.tuning.omega < 0.1), `another spring: ${x} ${v}`)
            if (shaded) {
                const shot = grabImage(scene), gap = b.mapToItem(scene, b.drop.x, (b.drop.y - b.drop.r) / 2)
                compare(shot.pixel(gap.x, gap.y), "#ffffff")
            }
            // off means letting go would act: anything less has it back, 48 of 50px too.
            for (const progress of [0.96, 0.999, 0]) {
                blob.follow(d.to.x, d.to.y, d.dir, progress)
                still()
                compare(b.drop.tear, 0, `${progress}`)
                compare(blob.phase, "held")
                blob.follow(d.to.x, d.to.y, d.dir, 1)
                still()
                compare(b.drop.tear, 1)
            }
            // a jitter turns the spring around where it is: no jump either way.
            for (let i = 0; i < 12; i++) {
                const was = b.drop, progress = i % 2 ? 1 : 0.99
                blob.follow(d.to.x, d.to.y, d.dir, progress)
                verify(Math.abs(b.drop.y - was.y) < 0.5 && Math.abs(b.drop.neck - was.neck) < 1, "jumped")
                compare(b.drop.tear, was.tear)
                wait(8)
            }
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
            blob.follow(300, 392, "up", 0.1)
            compare(held().drop.tear, 0)
        }

        function test_pixels_data() { return swipes }
        function test_pixels(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            swipe(d)
            const at = bead(held())
            let shot = grabImage(scene)
            // beside the glyph, if it has one.
            compare(shot.pixel(at.x, at.y + 26), "#000000")
            // it takes only its own part of the edge.
            compare(shot.pixel(320, 20), "#ffffff")
            blob.pop()
            tryVerify(() => !blob.active, 1000)
            shot = grabImage(scene)
            compare(shot.pixel(at.x, at.y), "#ffffff")
        }
    }
}
