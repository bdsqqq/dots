#version 440
// keyline.frag
// a tight dark keyline behind light glyphs on clear glass: the source's alpha
// dilated by `radius` px (a full ring) and fading out over a second ring at
// 2x, composited under the source. see Keyline.qml and docs/MATERIAL.md.
// the item's layer.sourceRect grows the texture by Keyline.pad on every side,
// so the keyline has room past the glyph's box; keyline.vert grows the quad
// to match.
// compiled to keyline.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;      // texture size in px, padding included
    float radius;   // keyline width in px
    float pad;      // capture padding past the item's box, in px
    vec4 keyline;   // keyline colour, premultiplied by Qt
};

layout(binding = 1) uniform sampler2D source;

float alphaAt(vec2 px) {
    return texture(source, px / size).a;
}

void main() {
    vec2 px = qt_TexCoord0 * size;
    vec4 src = texture(source, qt_TexCoord0);

    float near = 0.0;
    float far = 0.0;
    for (int i = 0; i < 12; i++) {
        float a = float(i) * 0.5235988;
        vec2 d = vec2(cos(a), sin(a));
        near = max(near, alphaAt(px + d * radius));
        near = max(near, alphaAt(px + d * radius * 0.5));
        far = max(far, alphaAt(px + d * radius * 2.0));
    }
    vec4 under = keyline * max(near, far * 0.45);
    fragColor = (src + under * (1.0 - src.a)) * qt_Opacity;
}
