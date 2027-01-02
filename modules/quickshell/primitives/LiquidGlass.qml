// LiquidGlass.qml
// paints glass: shaders/liquidglass.frag over a captured backdrop. the caller
// sizes it to the glass grown by spec.spill on every side (room for the
// shadow). one frame by default; a stack of up to five shapes draws in one
// pass, as separate outlines unless `merge` > 0 joins those within merge / 2
// of each other (glass.ts). see ../docs/MATERIAL.md.
//
// @prop metrics - a single frame's metrics (four radii); the shape is the
//   item minus spill. ignored when `shapes` is set
// @prop shapes - [{ x, y, width, height, metrics }] in the coordinates of the
//   item minus spill (the group's top-left is 0,0), each with its frame's
//   resolved radii. more than five is an error: paint those individually
// @prop backdrop - a texture provider covering the output (GlassBackdrop's
//   texture), or null for the opaque black face
// @prop spec - Theme.t.liquidGlass
// @prop tint - "stained" (default) | "clear" | { from: [fx, fy], to: [fx, fy],
//   startVeil, endVeil }, endpoints as fractions of the item minus spill |
//   { attached: { left, top, right, bottom: fade px }, overscan, startVeil,
//   endVeil, bridge: { from, to, taper } }, bezel bleed from physical edges
//   (glass.ts Tint); `bridge` keeps a hanging panel's span black, without rim
// @prop pour - null (default), or the launcher's drop hanging from the top bezel
//   (launcher/droplet.ts Drop) as { drop, x, y }: its shape in output px, and
//   the output's origin in the coordinates of `shapes`. one body with them
// @prop merge - smooth-min k; 0 (default) keeps shapes apart
// @prop progress - materialize, 0..1 (default 1): lens, highlights, rim,
//   shadow and free veil ramp from none; attached seams stay black and a null
//   backdrop draws the black face regardless (GlassMotion.qml)
// @prop byNiri - let niri draw it where it can, behind the window and with
//   nothing of a capture's lag (NiriGlass.qml, which says where that works).
//   `backdrop` isn't read then. false (default): always drawn here
// @prop drawnByNiri - read-only: niri draws it

import QtQuick
import "FrameLogic.js" as Logic

ShaderEffect {
    id: root

    property var metrics: null
    property var shapes: null
    property Item backdrop: null
    required property var spec
    property var tint: "stained"
    property var pour: null
    property real merge: 0
    property real progress: 1
    property bool byNiri: false
    readonly property bool drawnByNiri: niri.item?.supported ?? false

    onDrawnByNiriChanged: niri.stale = true
    onWidthChanged: niri.stale = true
    onHeightChanged: niri.stale = true
    onPackedChanged: niri.stale = true
    onMergeChanged: niri.stale = true
    onProgressChanged: niri.stale = true
    onResolvedTintChanged: niri.stale = true
    onPourDropChanged: niri.stale = true
    onPourNeckChanged: niri.stale = true
    onPourFromChanged: niri.stale = true
    onSpecChanged: niri.stale = true

    readonly property real spill: spec.spill
    readonly property var packed: Logic.packShapes(shapes ?? (metrics ? [{
        x: 0,
        y: 0,
        width: width - spill * 2,
        height: height - spill * 2,
        metrics: metrics
    }] : []), spill)
    function slot(quad) { return Qt.vector4d(quad[0], quad[1], quad[2], quad[3]) }
    readonly property var resolvedTint: Logic.resolveTint(tint, [spill, spill, width - spill * 2, height - spill * 2], spec)

    // shader inputs, named as in liquidglass.frag
    readonly property size size: Qt.size(width, height)
    // none: niri draws them.
    readonly property real count: drawnByNiri ? 0 : packed.count
    readonly property vector4d rect0: slot(packed.rects[0])
    readonly property vector4d rect1: slot(packed.rects[1])
    readonly property vector4d rect2: slot(packed.rects[2])
    readonly property vector4d rect3: slot(packed.rects[3])
    readonly property vector4d rect4: slot(packed.rects[4])
    readonly property vector4d radii0: slot(packed.radii[0])
    readonly property vector4d radii1: slot(packed.radii[1])
    readonly property vector4d radii2: slot(packed.radii[2])
    readonly property vector4d radii3: slot(packed.radii[3])
    readonly property vector4d radii4: slot(packed.radii[4])
    // mapToItem isn't tracked; placementKey reads every ancestor's position
    // (both ends) so this re-maps when any of them moves (glass.ts).
    readonly property point origin: {
        if (!backdrop) return Qt.point(0, 0)
        void Logic.placementKey(root, backdrop)
        return mapToItem(backdrop, 0, 0)
    }
    readonly property size backdropSize: backdrop ? Qt.size(backdrop.width, backdrop.height) : Qt.size(1, 1)
    readonly property real hasBackdrop: backdrop ? 1 : 0
    readonly property Item backdropSource: backdrop ?? blank
    // a GlassBackdrop may supply a tile; e.g. the center's blurred
    // texture is a plain ShaderEffectSource with no such mapping.
    function mapping(source: var): vector4d { return source?.sampleUV ?? Qt.vector4d(1, 1, 0, 0) }
    readonly property vector4d sampleUV: mapping(backdrop)
    readonly property vector4d tintRamp: slot(resolvedTint.ramp)
    readonly property vector4d tintVeil: slot(resolvedTint.veil)
    readonly property vector4d tintEdges: slot(resolvedTint.edges)
    readonly property vector4d tintContact: slot(resolvedTint.contact)
    readonly property vector4d tintBridge: slot(resolvedTint.bridge)
    readonly property vector4d pourDrop: pour ? Qt.vector4d(pour.drop.x, pour.drop.y, pour.drop.r, pour.drop.neck) : Qt.vector4d(0, 0, 0, 0)
    readonly property vector4d pourNeck: pour ? Qt.vector4d(pour.drop.root, pour.drop.tear, pour.drop.foot, pour.drop.shoulder) : Qt.vector4d(0, 0, 0, 0)
    readonly property vector3d pourFrom: pour ? Qt.vector3d(pour.x + spill, pour.y + spill, 1) : Qt.vector3d(0, 0, 0)
    readonly property real pourLean: pour?.drop.lean ?? 0
    readonly property vector4d bevel: Qt.vector4d(spec.bevelMax, spec.bevelShare, spec.bevelDepth, 0)
    readonly property real refraction: spec.refraction
    readonly property real ior: spec.ior
    readonly property vector4d rim: Qt.vector4d(spec.rimLit, spec.rimBottom, spec.rimQuiet, spec.rimDamp)
    readonly property vector4d edgeLight: Qt.vector4d(spec.edgeLight, spec.edgeFrom, spec.edgeFull, spec.edgeGlow)
    readonly property real fresnel: spec.fresnel
    readonly property real contact: spec.contact
    readonly property real glare: spec.glare
    readonly property real glareRadius: spec.glareRadius
    readonly property point light: Qt.point(-Math.SQRT1_2, -Math.SQRT1_2)
    readonly property real shadow: spec.shadow
    readonly property real shadowRadius: spec.shadowRadius
    readonly property point shadowOffset: Qt.point(0, spec.shadowOffsetY)

    // resolved here: a bare relative url resolves against whichever file
    // instantiates this (launcher/, the shell root), not primitives/.
    // Qt keeps a shader by its url for as long as the process lives, hot reloads
    // included: a new uniform needs a new fragment here, or the old shader draws on.
    fragmentShader: Qt.resolvedUrl("shaders/liquidglass.frag.qsb#lean")

    Loader {
        id: niri
        anchors.fill: parent
        active: root.byNiri
        source: active ? Qt.resolvedUrl("NiriGlass.qml") : ""
        // made once for a frame, when everything is where that frame has it: a step
        // of a finger moves most of what it is made of, one after the other.
        property bool stale: true
        onStaleChanged: if (stale && root.drawnByNiri) root.Window.window?.update()
        function pack(): void {
            stale = false
            item.values = root.width > 0 && root.height > 0 ? Logic.niriLens({
                width: root.width,
                height: root.height,
                packed: root.packed,
                merge: root.merge,
                progress: root.progress,
                tint: root.resolvedTint,
                pour: root.pour ? [
                    [root.pourDrop.x, root.pourDrop.y, root.pourDrop.z, root.pourDrop.w],
                    [root.pourNeck.x, root.pourNeck.y, root.pourNeck.z, root.pourNeck.w],
                    [root.pourFrom.x, root.pourFrom.y, root.pourFrom.z]
                ] : null,
                spec: root.spec,
                light: [root.light.x, root.light.y]
            }) : []
        }
        Connections {
            target: root.drawnByNiri ? root.Window.window : null
            function onAfterAnimating(): void { if (niri.stale) niri.pack() }
        }
    }

    // something to bind the sampler to when there's no snapshot; the shader
    // ignores it (hasBackdrop = 0).
    ShaderEffectSource {
        id: blank
        width: 1
        height: 1
        visible: false
        hideSource: true
        sourceItem: Rectangle { width: 1; height: 1; color: "black" }
    }
}
