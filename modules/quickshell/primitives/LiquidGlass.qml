// LiquidGlass.qml
// paints a glass Frame: shaders/liquidglass.frag over a frozen backdrop.
// the caller sizes it to the frame grown by spec.spill on every side (room
// for the shadow); the outline is the frame's resolved radii.
//
// @prop metrics - the frame's metrics (four radii)
// @prop backdrop - a texture provider covering the window (a
//   ShaderEffectSource), or null for the opaque black face
// @prop spec - Theme.t.liquidGlass

import QtQuick

ShaderEffect {
    id: root

    required property var metrics
    property Item backdrop: null
    required property var spec

    // shader inputs, named as in liquidglass.frag
    readonly property size size: Qt.size(width, height)
    readonly property real spill: spec.spill
    readonly property vector4d radii: Qt.vector4d(metrics.topLeft, metrics.topRight, metrics.bottomRight, metrics.bottomLeft)
    // mapToItem isn't tracked, so name what moves this item relative to the
    // backdrop: its own size (a right- or bottom-anchored frame shifts as it
    // grows) and the window's (the backdrop covers the window).
    readonly property point origin: {
        if (!backdrop) return Qt.point(0, 0)
        void width; void height; void backdrop.width; void backdrop.height
        return mapToItem(backdrop, 0, 0)
    }
    readonly property size backdropSize: backdrop ? Qt.size(backdrop.width, backdrop.height) : Qt.size(1, 1)
    readonly property real hasBackdrop: backdrop ? 1 : 0
    readonly property Item backdropSource: backdrop ?? blank
    readonly property real veil: spec.veil
    readonly property real rimVeil: spec.rimVeil
    readonly property real bezel: spec.bezel
    readonly property real thickness: spec.thickness
    readonly property real refraction: spec.refraction
    readonly property real ior: spec.ior
    readonly property real rim: spec.rim
    readonly property real rimWidth: spec.rimWidth
    readonly property real rimFar: spec.rimFar
    readonly property real fresnel: spec.fresnel
    readonly property real contact: spec.contact
    readonly property real glare: spec.glare
    readonly property real glareRadius: spec.glareRadius
    readonly property point light: Qt.point(-Math.SQRT1_2, -Math.SQRT1_2)
    readonly property real shadow: spec.shadow
    readonly property real shadowRadius: spec.shadowRadius
    readonly property point shadowOffset: Qt.point(0, spec.shadowOffsetY)

    fragmentShader: "shaders/liquidglass.frag.qsb"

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
