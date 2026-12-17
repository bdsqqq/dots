// KnobLens.qml
// a control's knob as Liquid Glass: set as the `layer.effect` of the item
// holding the control's track (fill, ticks), it draws the knob into that layer
// (shaders/knoblens.frag): a white pill at `glass` 0, a clear lens over the
// track's own pixels at 1, refracted at the rim. the layer gets the knob's
// room as margin around the track, so nothing clips; text stays outside it.
// "for sliders and toggles, the knob transforms into Liquid Glass during
// interaction" (developer.apple.com/documentation/technologyoverviews/
// adopting-liquid-glass#Controls).
//
// @prop lensRect - knob centre x, y and width, height in the layer's px
// @prop glass - 0 white pill .. 1 clear lens (a spring; overshoot is clamped)

import QtQuick

ShaderEffect {
    id: root

    property rect lensRect: Qt.rect(0, 0, 0, 0)
    property real glass: 0

    // shader inputs, named as in knoblens.frag
    readonly property size size: Qt.size(width, height)
    readonly property vector4d lens: Qt.vector4d(lensRect.x, lensRect.y, lensRect.width, lensRect.height)
    // bend only the outer band: the middle shows the value unmagnified.
    readonly property real bevel: Math.max(3, Math.min(lensRect.width, lensRect.height) * 0.28)
    // larger glass bends further (WWDC25 219).
    readonly property real refraction: Math.min(lensRect.width, lensRect.height) * 0.22
    property real lift: 0.10
    property real rimAlpha: 0.75
    // shadow only while it's glass, scaled by `glass` in the shader.
    property real shadow: 0.22
    property real shadowRadius: 6
    property point shadowOffset: Qt.point(0, 2)

    fragmentShader: Qt.resolvedUrl("shaders/knoblens.frag.qsb")
}
