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
// @prop hiddenTop, hiddenBottom - read-only: scrollable px left on each side
// @prop active - read-only: whether the effect is painting

import QtQuick
import "ScrollEdgeLogic.js" as Logic

ShaderEffect {
    id: root

    required property Flickable target
    property real bandTop: Logic.bareBand
    property real bandBottom: Logic.bareBand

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

    ShaderEffectSource {
        id: layer
        sourceItem: root.target
        live: true
        hideSource: root.active
        mipmap: true
        smooth: true
        // physical px, so the sharp middle isn't resampled.
        textureSize: Qt.size(Math.ceil(root.width * root.texelScale), Math.ceil(root.height * root.texelScale))
    }

    fragmentShader: Qt.resolvedUrl("shaders/scrolledge.frag.qsb")
}
