// VibrantInk.qml
// picks light or dark ink for a clear glass face from the frozen backdrop
// under it, the way Apple's clear glass flips labels and symbols with what's
// behind (WWDC25 219, 323). no keyline, no shader: an 8×8 downscale of the
// backdrop under `target` is grabbed once per placement, read back through a
// Canvas and averaged (glass.ts faceLuminance / pickInkTone).
//
// @prop target - the glass item whose footprint to sample
// @prop backdrop - GlassBackdrop's texture, or null (reads as black: light ink)
// @prop veil, lift - the face's veil and base lift (Tokens liquidGlass)
// @prop tone - read-only "light" | "dark"

import QtQuick
import "FrameLogic.js" as Logic

Item {
    id: root

    required property Item target
    property Item backdrop: null
    property real veil: 0
    property real lift: 0
    readonly property string tone: probed
    property string probed: "light"

    readonly property int grid: 8
    // the footprint in backdrop coordinates; mapToItem isn't tracked, so
    // name what moves it (as LiquidGlass.origin does).
    readonly property rect footprint: {
        if (!backdrop || !target) return Qt.rect(0, 0, 0, 0)
        void target.x; void target.y; void target.width; void target.height
        void backdrop.x; void backdrop.y; void backdrop.width; void backdrop.height
        const p = target.mapToItem(backdrop, 0, 0)
        return Qt.rect(p.x, p.y, target.width, target.height)
    }

    visible: false
    onFootprintChanged: settle.restart()
    onBackdropChanged: { if (!backdrop) probed = "light"; settle.restart() }
    onVeilChanged: settle.restart()

    // coalesce the layout's first few passes into one grab.
    Timer {
        id: settle
        interval: 16
        onTriggered: root.probe()
    }

    function probe() {
        if (!backdrop || footprint.width < 1 || footprint.height < 1) return
        sample.grabToImage(function(result) {
            reader.pending = result.url
            reader.loadImage(result.url)
            if (reader.isImageLoaded(result.url)) reader.read()
        }, Qt.size(grid, grid))
    }

    ShaderEffectSource {
        id: sample
        width: root.grid
        height: root.grid
        sourceItem: root.backdrop
        sourceRect: root.footprint
        textureSize: Qt.size(root.grid, root.grid)
        live: false
        smooth: true
        Component.onCompleted: scheduleUpdate()
        onSourceRectChanged: scheduleUpdate()
        onSourceItemChanged: scheduleUpdate()
    }

    Canvas {
        id: reader
        property string pending: ""
        width: root.grid
        height: root.grid
        renderStrategy: Canvas.Immediate
        onImageLoaded: read()
        function read() {
            if (!pending) return
            const ctx = getContext("2d")
            ctx.clearRect(0, 0, width, height)
            ctx.drawImage(pending, 0, 0, width, height)
            const data = ctx.getImageData(0, 0, width, height).data
            unloadImage(pending)
            pending = ""
            root.probed = Logic.pickInkTone(Logic.faceLuminance(data, root.veil, root.lift))
        }
    }
}
