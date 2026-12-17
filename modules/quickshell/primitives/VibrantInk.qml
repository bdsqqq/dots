// VibrantInk.qml
// picks light or dark ink for a clear glass face from the frozen backdrop
// under it, the way Apple's clear glass flips labels and symbols with what's
// behind (WWDC25 219, 323). no keyline, no shader: an 8×8 downscale of the
// backdrop under `target` is grabbed once per placement, read back through a
// Canvas and averaged (glass.ts faceLuminance / pickInkTone).
//
// `resolved` turns true with the first reading, or after `deadline` ms with
// the light ink; hide the content until then (Frame.inkReady), so it shows in
// its final colours instead of animating through the wrong ones.
//
// @prop target - the glass item whose footprint to sample
// @prop backdrop - GlassBackdrop's texture, or null (reads as black: light ink)
// @prop veil, lift - the face's veil and base lift (Tokens liquidGlass)
// @prop deadline - ms to wait for the first reading
// @prop tone - read-only "light" | "dark"
// @prop cells - read-only: the same reading per grab pixel (grid × grid,
//   row-major luminance), for per-region ink (Frame.inkAt, glass.ts
//   regionLuminance); empty until the first reading
// @prop resolved - read-only; true once `tone` is worth showing

import QtQuick
import "FrameLogic.js" as Logic

Item {
    id: root

    required property Item target
    property Item backdrop: null
    property real veil: 0
    property real lift: 0
    property int deadline: 150
    readonly property string tone: probed
    readonly property bool resolved: settled
    property string probed: "light"
    property var cells: []
    property bool settled: false
    // bumps with every backdrop: a new snapshot at the same spot is a new reading.
    property int generation: 0
    property int retries: 0
    readonly property int maxRetries: 6

    readonly property int grid: 8
    // where the target sits on the backdrop; placementKey reads every
    // ancestor's position, so a moved parent re-probes (glass.ts).
    readonly property string placement: Logic.placementKey(target, backdrop)
    readonly property rect footprint: {
        if (!backdrop || !target || !placement) return Qt.rect(0, 0, 0, 0)
        const p = target.mapToItem(backdrop, 0, 0)
        return Qt.rect(p.x, p.y, target.width, target.height)
    }
    // what a grab was taken for; a callback for anything else is stale.
    readonly property string identity: generation + "|" + placement + "|" + veil + "|" + lift
    // a grab fails while the window isn't exposed; retry when it is.
    readonly property bool exposed: Window.window !== null && Window.window.visible

    visible: false
    onIdentityChanged: { retries = 0; settle.restart() }
    // a new snapshot is a new showing: unresolved until it's read.
    onBackdropChanged: {
        probed = "light"
        cells = []
        generation++
        settled = false
        timeout.restart()
        settle.restart()
    }
    onExposedChanged: if (exposed) { retries = 0; settle.restart() }
    Component.onCompleted: { settle.restart(); timeout.start() }

    // coalesce the layout's first few passes into one grab.
    Timer {
        id: settle
        interval: 16
        onTriggered: root.probe()
    }

    // retry a rejected grab while the window is up (a hidden one waits for
    // exposedChanged).
    Timer {
        id: retry
        interval: 50
        onTriggered: root.probe()
    }

    Timer {
        id: timeout
        interval: root.deadline
        onTriggered: root.settled = true
    }

    function probe() {
        if (!backdrop || footprint.width < 1 || footprint.height < 1) return
        const taken = identity
        const ok = sample.grabToImage(function(result) {
            if (taken !== root.identity || !root.backdrop) return
            reader.take(result.url)
        }, Qt.size(grid, grid))
        if (!ok && exposed && retries < maxRetries) { retries++; retry.restart() }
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
        // the newest grab wins; an older one still loading is dropped.
        function take(url) {
            if (pending && pending !== url) unloadImage(pending)
            pending = url
            loadImage(url)
            if (isImageLoaded(url)) read()
        }
        function read() {
            if (!pending || !isImageLoaded(pending)) return
            const ctx = getContext("2d")
            ctx.clearRect(0, 0, width, height)
            ctx.drawImage(pending, 0, 0, width, height)
            const data = ctx.getImageData(0, 0, width, height).data
            unloadImage(pending)
            pending = ""
            // tone first: content takes its colours while still hidden, then
            // resolved reveals it (Frame.inkReady).
            const cells = Logic.cellLuminance(data, root.veil, root.lift)
            root.cells = cells
            root.probed = Logic.pickInkTone(cells.length ? cells.reduce((a, b) => a + b, 0) / cells.length : 0)
            timeout.stop()
            root.settled = true
        }
    }
}
