#version 440
// keyline.vert
// grows Keyline's quad by `pad` px on every side. a layer.effect always gets
// its item's own size (QQuickItemLayer::updateGeometry), but the item's
// layer.sourceRect captures `pad` px more on each side, so the default quad
// would squeeze that padded texture into the glyph's box and shrink it. each
// corner moves outward instead, keeping texel and pixel at 1:1.
// compiled to keyline.vert.qsb by ../build-shaders.ts.

layout(location = 0) in vec4 qt_Vertex;
layout(location = 1) in vec2 qt_MultiTexCoord0;
layout(location = 0) out vec2 qt_TexCoord0;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;      // texture size in px, padding included
    float radius;   // keyline width in px
    float pad;      // capture padding past the item's box, in px
    vec4 keyline;   // keyline colour, premultiplied by Qt
};

void main() {
    qt_TexCoord0 = qt_MultiTexCoord0;
    vec2 grow = (qt_MultiTexCoord0 * 2.0 - 1.0) * pad;
    gl_Position = qt_Matrix * vec4(qt_Vertex.xy + grow, qt_Vertex.zw);
}
