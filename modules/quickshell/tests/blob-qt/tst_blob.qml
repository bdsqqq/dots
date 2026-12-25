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
    Rectangle { anchors.fill: parent; color: "white" }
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
            blob.begin("left", 4, 200)
            still()
            const old = held()
            blob.begin("right", 636, 200)
            compare(old.phase, "retracting")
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

        function test_bad_input() {
            ignoreWarning(/NavigationBlob: no zone top/)
            blob.begin("top", 100, 0)
            verify(!blob.active)
            blob.begin("left", 4, 200)
            blob.follow(10, 190, null, NaN)
            compare(held().progress, 0)
            blob.follow(10, 190, null, 7)
            compare(held().progress, 1)
        }

        function test_pixels_data() { return swipes }
        function test_pixels(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            swipe(d)
            const at = bead(held())
            let shot = grabImage(scene)
            compare(shot.pixel(at.x, at.y), "#000000")
            // it takes only its own part of the edge.
            compare(shot.pixel(320, 20), "#ffffff")
            blob.pop()
            tryVerify(() => !blob.active, 1000)
            shot = grabImage(scene)
            compare(shot.pixel(at.x, at.y), "#ffffff")
        }
    }
}
