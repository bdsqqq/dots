// primitives/NavigationBlob.qml through its own functions. ./run.ts runs it.
import QtQuick
import QtTest
import "primitives" as Primitives
import "design" as Design
import "launcher/LauncherLogic.js" as Drops

Item {
    id: scene
    width: 640
    height: 400
    Rectangle { id: backdrop; anchors.fill: parent; color: "white" }
    Primitives.NavigationBlob { id: blob }

    TestCase {
        name: "blob"
        when: windowShown

        readonly property var swipes: [
            { tag: "left up", zone: "left", dir: "up", from: Qt.point(4, 300), to: Qt.point(24, 160) },
            { tag: "right down", zone: "right", dir: "down", from: Qt.point(636, 100), to: Qt.point(616, 240) },
            { tag: "bottom left", zone: "bottom", dir: "left", from: Qt.point(400, 396), to: Qt.point(240, 380) },
            { tag: "bottom up", zone: "bottom", dir: "up", from: Qt.point(300, 396), to: Qt.point(310, 276) }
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
            const b = held(), foot = b.drop.root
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
                verify(last.r < 1.5, `${last.r}`)
                verify(seen.every(s => s.x === seen[0].x))
            } else {
                // back to its foot, still joined to it.
                verify(seen.every(s => s.tear === 0 && Math.abs(s.root - foot) < 0.01))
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
            // its bead carries none.
            { zone: "left", dir: "up", dx: 4, dy: -33, hint: "" },
            { zone: "left", dir: "down", dx: 4, dy: 33, hint: "" }
        ].map(d => Object.assign(d, { tag: d.zone + " " + d.dir }))
        function test_sign_data() { return signs }
        function test_sign(d) {
            const from = d.zone === "bottom" ? Qt.point(320, 396) : Qt.point(d.zone === "left" ? 4 : 636, 200)
            const finger = Qt.point(from.x + d.dx, from.y + d.dy)
            blob.begin(d.zone, from.x, from.y)
            blob.follow(finger.x, finger.y, d.dir, 0)
            const b = held(), g = sign(b)
            still()
            compare(g.visible, d.hint !== "")
            compare(blob.hint, d.hint)
            if (!d.hint) return
            // even at the smallest, all of it is in the bead, upright and clear of the fingertip.
            const mid = g.mapToItem(scene, 12, 12), at = bead(b)
            fuzzyCompare(mid.x, at.x, 0.01)
            fuzzyCompare(mid.y, at.y, 0.01)
            const top = g.mapToItem(scene, 12, 0)
            fuzzyCompare(top.x, mid.x, 0.01)
            fuzzyCompare(top.y, mid.y - 12, 0.01)
            verify(12 * Math.SQRT2 < b.drop.r)
            const inward = d.zone === "bottom" ? finger.y - mid.y : finger.x - mid.x
            verify(inward - 12 > (d.hint === "overview" ? 20 : 24), `${inward}`)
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
        function test_turns_to_navigation() {
            blob.begin("right", 636, 120)
            for (let x = 636; x >= 560; x -= 8) blob.follow(x, 120, 636 - x < 12 ? null : "left", Math.min((636 - x) / 33, 1))
            wait(100)
            blob.follow(562, 128, null, 0)
            verify(!blob.active)
            blob.follow(562, 135, "down", 0.2)
            const b = held(), g = sign(b)
            compare(blob.hint, "workspace-up")
            blob.follow(562, 180, "down", 1)
            still()
            compare(held(), b)
            compare(drawn().length, 1)
            // where the finger is by now, not at the edge under it.
            verify(562 - bead(b).x - 12 > 24)
            compare(g.shown, 1)
            blob.pop()
            compare(blob.phase, "popping")
            tryVerify(() => !blob.active, 1000)
        }
        // and the other way: the bead is the edge's again, and doesn't come along.
        function test_turns_from_navigation_data() {
            return [{ tag: "inward", zone: "right", dir: "left" }, { tag: "undecided", zone: "right", dir: null }, { tag: "left edge, inward", zone: "left", dir: "right" }]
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
            verify(seen.every(s => s.y <= deep + 0.01 && Math.abs(s.x - along) < 73), "it followed the panel")
            // the same finger may still change its mind.
            blob.follow(x, 240, "down", 1)
            compare(blob.phase, "held")
            compare(drawn().length, 1)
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
            const see = () => seen.push([b.drop.y, b.drop.r, b.drop.neck, g.mapToItem(scene, 12, 12), bead(b), Date.now()])
            see()
            b.dropChanged.connect(see)
            if (d.through) {
                blob.follow(312, 327, null, 0)
                compare(blob.hint, "")
                verify(!g.visible)
                compare(held(), b)
                wait(30)
            }
            for (let x = 306; x >= 240; x -= 6) {
                blob.follow(x, 328, "left", Math.min((320 - x) / 80, 1))
                compare(blob.hint, "column-right")
                wait(8)
            }
            still()
            b.dropChanged.disconnect(see)
            compare(held(), b)
            compare(drawn().length, 1)
            for (let i = 0; i < seen.length; i++) {
                const [y, r, neck, glyph, at, t] = seen[i]
                verify(y > deep - 4, `back to the edge: ${y} from ${deep}`)
                fuzzyCompare(glyph.x, at.x, 0.01)
                fuzzyCompare(glyph.y, at.y, 0.01)
                if (i === 0) continue
                const [y0, r0, neck0, , , t0] = seen[i - 1]
                // the springs' own speed: a late frame may take a longer step.
                const step = 6 + (t - t0) * 0.4
                verify(Math.abs(y - y0) < step && Math.abs(r - r0) < step && Math.abs(neck - neck0) < step * 2, `jumped: ${[y0, y, r0, r, neck0, neck]}`)
            }
            compare(g.shown, 1)
        }
        function test_sign_ends_data() {
            return [].concat(...signs.filter(d => d.hint).map(d => ["pop", "retract"].map(end => Object.assign({}, d, { tag: `${d.tag} ${end}`, end: end }))))
        }
        function test_sign_ends(d) {
            blob.begin(d.zone, 320, 200)
            blob.follow(320 + d.dx, 200 + d.dy, d.dir, 1)
            const b = held(), g = sign(b)
            still()
            const full = g.shown
            const seen = []
            const see = () => { if (b.drop) seen.push([g.shown, 12 * Math.SQRT2 * g.scale, b.drop.r, b.drop.y]) }
            b.dropChanged.connect(see)
            blob[d.end]()
            tryVerify(() => !blob.active, 1000)
            b.dropChanged.disconnect(see)
            verify(seen.some(s => s[0] > 0 && s[0] < full), "fades")
            for (const [opacity, reach, r, y] of seen) if (opacity > 0.01) verify(reach < r && y > 12, `${opacity} ${reach} ${r} ${y}`)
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
                    for (let i = 23; i < 50; i++) {
                        const x = Math.round(at.x + (d.zone === "bottom" ? sign * i : 0))
                        const y = Math.round(at.y + (d.zone === "bottom" ? 0 : sign * i))
                        light = Math.max(light, shot.red(x, y))
                    }
                    verify(light >= 18, "bead vanished over black: " + light)
                }
            } finally { backdrop.color = "white" }
        }

        function test_pixels_data() { return swipes }
        function test_pixels(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            swipe(d)
            const at = bead(held())
            let shot = grabImage(scene)
            // beside the glyph, if it has one.
            compare(shot.pixel(at.x, at.y + 22), "#000000")
            // it takes only its own part of the edge.
            compare(shot.pixel(320, 20), "#ffffff")
            blob.pop()
            tryVerify(() => !blob.active, 1000)
            shot = grabImage(scene)
            compare(shot.pixel(at.x, at.y), "#ffffff")
        }
    }
}
