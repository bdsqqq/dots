// Keyline.qml
// a layer.effect that draws a tight dark keyline under light glyphs, for text
// and symbols on clear glass (docs/MATERIAL.md: "give light glyphs a tight
// dark keyline"): the glyph's alpha dilated by `radius` px, a fainter ring out
// to 2x, composited below it. one pass, no blur chain. the item grows its
// layer by 2 * radius + 1 px so the keyline isn't clipped at the glyph's box:
//
//   layer.enabled: ink.keyline !== undefined
//   layer.sourceRect: Qt.rect(-3, -3, width + 6, height + 6)
//   layer.effect: Keyline { color: ink.keyline }
//
// @prop color - keyline colour; its alpha sets the strength
// @prop radius - keyline width in logical px

import QtQuick

ShaderEffect {
    property color color: Qt.rgba(0, 0, 0, 0.6)
    property real radius: 1
    readonly property size size: Qt.size(width, height)
    readonly property color keyline: color

    fragmentShader: Qt.resolvedUrl("shaders/keyline.frag.qsb")
}
