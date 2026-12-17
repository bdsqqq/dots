#version 440
// goomask.frag
// clips the expansion's ink to the morph's one outline (googlass.frag's
// field, ../../controlcenter/goo.ts gooField), antialiased: no square
// corners mid-morph. a layer.effect on ExpansionLayer.qml's ink, only while
// the spring runs; settled, the ink draws unclipped by any pass.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;
    vec4 tail;
    vec4 card;
    vec2 radii;
    float merge;
};
layout(binding = 1) uniform sampler2D source;

float sdBox(vec2 p, vec4 r, float rad) {
    vec2 h = r.zw * 0.5;
    vec2 q = p - r.xy - h;
    rad = clamp(rad, 0.0, min(h.x, h.y));
    vec2 d = abs(q) - h + rad;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - rad;
}

float smin(float a, float b, float k) {
    if (k <= 0.0) return min(a, b);
    float h = max(k - abs(a - b), 0.0);
    return min(a, b) - h * h / (4.0 * k);
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    float d = smin(sdBox(p, tail, radii.x), sdBox(p, card, radii.y), merge);
    fragColor = texture(source, qt_TexCoord0) * clamp(0.5 - d, 0.0, 1.0) * qt_Opacity;
}
