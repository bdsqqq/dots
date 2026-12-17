// ScrollEdge.qml
// the scroll edge effect for one Flickable (../docs/MATERIAL.md, "scroll past
// the fold"): rows blur and fade as they slide under floating chrome or past
// a bare edge, and come back sharp at each true end. it takes a live layer of
// the viewport only (hideSource) and repaints it once through
// shaders/scrolledge.frag; never the header, backdrop or glass under it.
// taps still reach the flickable: this item takes no input.
//
// place it over the flickable with the same geometry, as a sibling below any
// header that should stay sharp. a list that fits gets no effect at all: the
// flickable paints itself and no layer exists.
//
// @prop target - the Flickable (ListView, GridView) to treat
// @prop bandTop - effect depth at the top: header depth + 12 under a header,
//   32 at a bare edge (scrolledge.ts), 0 for none
// @prop bandBottom - same, at the bottom
// @prop clipShapes - optional: up to two { x, y, width, height, metrics }
//   in the target's coordinates, joined by `clipMerge` as LiquidGlass joins
//   its lobes; rows are clipped to their outline, so content scrolled behind
//   a header stays inside the glass
// @prop clipMerge - the shapes' smooth-min k (Tokens liquidGlass.merge)
// @prop rows - optional: up to two { top, bottom, radius } in viewport px,
//   rows that blur on their own (a receding notification, stack.ts); a pixel
//   in one blurs by max(radius, 10b), never both stacked (scrolledge.ts
//   radiusAt). default none: the plain edge
// @prop bottomInset - px of the target below a clip that hides them; the
//   bottom band is measured from the visible edge
// @prop hiddenTop, hiddenBottom - read-only: scrollable px left on each side
// @prop active - read-only: whether the effect is painting

import QtQuick
import "ScrollEdgeLogic.js" as Logic

ShaderEffect {
    id: root

    required property Flickable target
    property real bandTop: Logic.bareBand
    property real bandBottom: Logic.bareBand
    property var clipShapes: []
    property real clipMerge: 0
    property var rows: []
    property real bottomInset: 0

    readonly property var viewport: ({
        contentY: target.contentY,
        originY: target.originY,
        contentHeight: target.contentHeight,
        height: target.height,
        topMargin: target.topMargin,
        bottomMargin: target.bottomMargin
    })
    readonly property var extents: Logic.hidden(viewport)
    readonly property real hiddenTop: extents.top
    readonly property real hiddenBottom: extents.bottom
    readonly property bool active: target.visible && !Logic.fits(viewport) && (bandTop > 0 || bandBottom > 0)

    /** the contentY that shows a row wholly in the sharp area (scrolledge.ts reveal). */
    function reveal(rowTop: real, rowHeight: real): real {
        return Logic.reveal(rowTop, rowHeight, viewport, bandTop, bandBottom)
    }

    x: target.x
    y: target.y
    width: target.width
    height: target.height
    visible: active

    // shader inputs, named as in scrolledge.frag
    readonly property size size: Qt.size(width, height)
    readonly property point hidden: Qt.point(hiddenTop, hiddenBottom)
    readonly property point band: Qt.point(bandTop, bandBottom)
    readonly property real texelScale: Window.window ? Window.window.devicePixelRatio : 1
    readonly property ShaderEffectSource source: layer
    readonly property real clipCount: Math.min(2, clipShapes.length)
    function clipRect(i) {
        const s = clipShapes[i]
        return s ? Qt.vector4d(s.x, s.y, s.width, s.height) : Qt.vector4d(0, 0, 0, 0)
    }
    function clipRadii(i) {
        const m = clipShapes[i] ? clipShapes[i].metrics : null
        return m ? Qt.vector4d(m.topLeft, m.topRight, m.bottomRight, m.bottomLeft) : Qt.vector4d(0, 0, 0, 0)
    }
    readonly property vector4d clipRect0: clipRect(0)
    readonly property vector4d clipRect1: clipRect(1)
    readonly property vector4d clipRadii0: clipRadii(0)
    readonly property vector4d clipRadii1: clipRadii(1)
    readonly property real rowCount: Math.min(Logic.maxRows, rows.length)
    function row(i) {
        const r = rows[i]
        return r ? Qt.vector4d(r.top, r.bottom, r.radius, 0) : Qt.vector4d(0, 0, 0, 0)
    }
    readonly property vector4d row0: row(0)
    readonly property vector4d row1: row(1)

    ShaderEffectSource {
        id: layer
        // detached while bypassed, so Qt releases the target's layer.
        sourceItem: root.active ? root.target : null
        live: true
        hideSource: root.active
        mipmap: true
        smooth: true
        // physical px, so the sharp middle isn't resampled.
        textureSize: Qt.size(Math.ceil(root.width * root.texelScale), Math.ceil(root.height * root.texelScale))
    }

    fragmentShader: Qt.resolvedUrl("shaders/scrolledge.frag.qsb")
}
