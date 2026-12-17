#version 440
// scrolledge.frag
// the scroll edge effect (../../docs/MATERIAL.md, "scroll past the fold"):
// one pass over a live layer of a scrolling viewport, blurring and fading its
// premultiplied pixels as they slide under floating chrome or past a bare
// edge. per edge, b = S(hidden / 16) × S(1 − distance / band); the stronger
// edge wins. blur radius 10b, then RGBA × (1 − .85b). ../scrolledge.ts is the
// reference for this math; ../ScrollEdge.qml binds it. compiled to
// scrolledge.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px of the viewport.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // viewport size
    vec2 hidden;        // scrollable px left above, below; 0 at a true end
    vec2 band;          // band depth at the top, bottom edge; 0 = no effect
    float texelScale;   // physical px per logical px, for the mip level
};
layout(binding = 1) uniform sampler2D source;   // premultiplied, mipmapped

const float hiddenRamp = 16.0;
const float blurRadius = 10.0;
const float fadeAmount = 0.85;
const int taps = 24;
const float golden = 2.39996323;

float smoothUnit(float t) {
    float u = clamp(t, 0.0, 1.0);
    return u * u * (3.0 - 2.0 * u);
}

float edgeStrength(float h, float distance, float depth) {
    if (depth <= 0.0 || h <= 0.0) return 0.0;
    return smoothUnit(h / hiddenRamp) * smoothUnit(1.0 - distance / depth);
}

// outside the viewport is clipped content: transparent, not the edge pixel.
vec4 tap(vec2 p, float lod) {
    if (p.x < 0.0 || p.y < 0.0 || p.x > size.x || p.y > size.y) return vec4(0.0);
    return textureLod(source, p / size, lod);
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    float b = max(edgeStrength(hidden.x, p.y, band.x), edgeStrength(hidden.y, size.y - p.y, band.y));
    if (b < 0.002) {
        fragColor = texture(source, qt_TexCoord0) * qt_Opacity;
        return;
    }
    float r = blurRadius * b;
    // a vogel disk of r: taps sit about r / sqrt(taps / 2) apart, so read a
    // mip that wide to fill the gaps instead of adding taps.
    float lod = max(0.0, log2(r * texelScale / sqrt(float(taps) * 0.5)));
    vec4 sum = vec4(0.0);
    for (int i = 0; i < taps; i++) {
        float k = float(i) + 0.5;
        float a = k * golden;
        vec2 o = vec2(cos(a), sin(a)) * r * sqrt(k / float(taps));
        sum += tap(p + o, lod);
    }
    fragColor = sum / float(taps) * (1.0 - fadeAmount * b) * qt_Opacity;
}
