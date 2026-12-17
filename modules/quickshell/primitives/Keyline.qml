// Keyline.qml
// a layer.effect that draws a tight dark keyline under light glyphs, for text
// and symbols on clear glass (docs/MATERIAL.md: "give light glyphs a tight
// dark keyline"): the glyph's alpha dilated by `radius` px, a fainter ring out
// to 2x, composited below it. one pass, no blur chain. the item grows its
// layer by `pad` (3) px on every side so the keyline isn't clipped at the
// glyph's box, and keyline.vert grows the effect's quad by the same, since
// Qt sizes a layer.effect to the item and would otherwise squeeze the padded
// capture into it, shrinking the glyph:
//
//   layer.enabled: ink.keyline !== undefined
//   layer.sourceRect: Qt.rect(-3, -3, width + 6, height + 6)
//   layer.effect: Keyline { color: ink.keyline }
//
// @prop color - keyline colour; its alpha sets the strength
// @prop radius - keyline width in logical px
// @prop pad - must match the caller's layer.sourceRect padding

import QtQuick

ShaderEffect {
    property color color: Qt.rgba(0, 0, 0, 0.6)
    property real radius: 1
    property real pad: 3
    readonly property size size: Qt.size(width + 2 * pad, height + 2 * pad)
    readonly property color keyline: color

    vertexShader: Qt.resolvedUrl("shaders/keyline.vert.qsb")
    fragmentShader: Qt.resolvedUrl("shaders/keyline.frag.qsb")
}
