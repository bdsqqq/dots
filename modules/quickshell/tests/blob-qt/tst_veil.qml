// the bar's veil alone (primitives/shaders/edgeveil.frag) over what niri blurs,
// against center.ts and against the pass that blurs and darkens in one
// (edgeblur.frag). ./run.ts runs it.
import QtQuick
import QtTest
import "primitives/FrameLogic.js" as Logic

Item {
    id: scene
    width: 640
    height: 96
    property real progress: 0
    property real level: 1
    property bool onePass: false
    property real handoff: 0
    // the bar's veil has only its top band, and the center's is there as well.
    property bool two: false
    property real seamTop: 0
    readonly property real topBand: Logic.barBand(32)

    Rectangle { id: flat; anchors.fill: parent; color: Qt.rgba(scene.level, scene.level, scene.level, 1) }
    ShaderEffectSource { id: seen; anchors.fill: parent; visible: false; sourceItem: flat }
    ShaderEffect {
        id: veil
        anchors.fill: parent
        visible: !scene.onePass
        readonly property size size: Qt.size(width, height)
        readonly property point origin: Qt.point(0, 0)
        readonly property size backdropSize: Qt.size(640, 800)
        readonly property real band: 500
        readonly property real progress: scene.two ? 0 : scene.progress
        readonly property real veilMax: Logic.edgeVeilMax
        readonly property real texelScale: 1
        readonly property real topBand: scene.topBand
        readonly property real topVeilMax: Logic.barVeilMax
        readonly property real cornerRadius: 0
        readonly property real seamFade: 0
        readonly property real seamTop: 0
        readonly property real besides: 0
        readonly property real handoffBelow: scene.handoff
        readonly property real handoffBand: band
        fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeveil.frag.qsb")
    }
    ShaderEffect {
        anchors.fill: parent
        visible: scene.two
        readonly property size size: veil.size
        readonly property point origin: veil.origin
        readonly property size backdropSize: veil.backdropSize
        readonly property real band: veil.band
        readonly property real progress: scene.progress
        readonly property real veilMax: veil.veilMax
        readonly property real texelScale: 1
        readonly property real topBand: veil.topBand
        readonly property real topVeilMax: veil.topVeilMax
        readonly property real cornerRadius: 0
        readonly property real seamTop: scene.seamTop
        readonly property real seamFade: seamTop > 0 ? topBand - seamTop : 0
        readonly property real besides: 1
        readonly property real handoffBelow: 0
        readonly property real handoffBand: 0
        fragmentShader: veil.fragmentShader
    }
    ShaderEffect {
        anchors.fill: parent
        visible: scene.onePass
        readonly property Item source: seen
        readonly property real sourceScaleX: 1
        readonly property real sourceScaleY: 1
        readonly property size size: veil.size
        readonly property point origin: veil.origin
        readonly property size backdropSize: veil.backdropSize
        readonly property real band: veil.band
        readonly property real progress: scene.progress
        readonly property real blurMax: Logic.edgeBlurMax
        readonly property real veilMax: veil.veilMax
        readonly property real texelScale: 1
        readonly property real topBand: veil.topBand
        readonly property real topBlurMax: Logic.barBlurMax
        readonly property real topVeilMax: veil.topVeilMax
        readonly property real seamFade: 0
        readonly property point under: Qt.point(0, 0)
        readonly property real cornerRadius: 0
        fragmentShader: Qt.resolvedUrl("primitives/shaders/edgeblur.frag.qsb")
    }

    TestCase {
        name: "veil"
        when: windowShown

        // per 8×8 block, so the dither averages out.
        function worst(d) {
            scene.level = d.level
            scene.progress = d.progress
            scene.onePass = d.onePass
            scene.two = d.two ?? false
            scene.seamTop = d.seamTop ?? 0
            wait(50)
            const shot = grabImage(scene)
            let most = 0
            for (let by = 0; by < scene.height; by += 8) for (let bx = 0; bx < scene.width; bx += 8) {
                let off = 0
                for (let y = by; y < by + 8; y++) for (let x = bx; x < bx + 8; x++) {
                    const right = Logic.edgeAt(scene.width - x - 0.5, veil.band, scene.progress)
                    const top = Logic.edgeAt(y + 0.5, scene.topBand, 1, Logic.barBlurMax, Logic.barVeilMax)
                    const strip = scene.seamTop > 0 && y + 0.5 >= scene.seamTop ? Logic.edgeAt(scene.seamTop, scene.topBand, 1, Logic.barBlurMax, Logic.barVeilMax).veil : 0
                    const seen = strip > 0 ? Logic.seamComposite(1, 1, right.veil, top.veil, strip) : 1 - Logic.edgeMix(right, top).veil
                    off += shot.red(x, y) - Math.round(d.level * 255) * seen
                }
                most = Math.max(most, Math.abs(off / 64))
            }
            return most
        }
        // what the notification center paints itself: from that row down, all of
        // it with a hair above 0 (Bar.qml handoffBelow).
        function test_the_center_has_its_band_data() { return [{ tag: "all", from: 0.001 }, { tag: "below the strip", from: 32 }] }
        function test_the_center_has_its_band(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            scene.level = 1
            scene.progress = 1
            scene.onePass = false
            scene.handoff = d.from
            wait(50)
            const shot = grabImage(scene), edge = scene.width - veil.band
            for (let y = 0; y < scene.height; y++) for (const x of [edge, 400, 639])
                compare(shot.red(x, y) === 255, y >= d.from - 0.5, x + "," + y)
            verify(shot.red(edge - 1, 0) < 60, "beside it the bar's own")
            scene.handoff = 0
        }
        function test_the_veil_is_center_ts_data() {
            const all = []
            for (const level of [1, 0.6, 0.2]) for (const progress of [0, 0.5, 1]) for (const onePass of [false, true])
                all.push({ tag: `${onePass ? "one pass" : "veil"} ${level} ${progress}`, level, progress, onePass })
            for (const level of [1, 0.6]) for (const progress of [0.5, 1]) for (const seamTop of [0, 32])
                all.push({ tag: `two veils${seamTop > 0 ? ", seam" : ""} ${level} ${progress}`, level, progress, onePass: false, two: true, seamTop })
            return all
        }
        function test_the_veil_is_center_ts(d) {
            if (scene.GraphicsInfo.api === GraphicsInfo.Software) skip("no shaders on this platform")
            const off = worst(d)
            console.info(`off by ${off.toFixed(3)} of 255`)
            verify(off <= 1, "off by " + off)
        }
    }
}
