#version 440
// edgeblur.frag
// the progressive edge blur behind the notification center
// (../../NotificationCenter.qml, right bezel) and the bar (../../Bar.qml, top
// bezel): one pass over the live capture, blurring and darkening it
// progressively from one bezel. t = distance from that edge / band; s = S(1 − t) ×
// progress; blur radius blurMax × s, rgb × (1 − veilMax × s). at the band's
// inner edge s = 0 and the pass reads the backdrop unchanged, so it meets the
// desktop without a seam. ../center.ts edgeAt is the reference for this
// math. compiled to edgeblur.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // this item's size; `edge` names which side is the bezel
    vec2 origin;        // this item's top-left in the backdrop
    vec2 backdropSize;  // the backdrop (the whole output)
    float band;         // the effect fades to nothing this far in
    float progress;     // 0 closed .. 1 open
    float blurMax;      // radius at the bezel
    float veilMax;      // darkening at the bezel
    float texelScale;   // physical px per logical px, for the mip level
    float edge;         // the bezel side: 0 right, 1 top
};
layout(binding = 1) uniform sampler2D source;   // the backdrop, mipmapped

const int taps = 20;
const float golden = 2.39996323;

float smoothUnit(float t) {
    float u = clamp(t, 0.0, 1.0);
    return u * u * (3.0 - 2.0 * u);
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    float distance = edge > 0.5 ? p.y : size.x - p.x;
    float t = max(0.0, distance) / max(band, 1.0);
    float s = smoothUnit(1.0 - t) * clamp(progress, 0.0, 1.0);
    vec2 q = p + origin;
    if (s < 0.002) {
        // an explicit level: implicit derivatives are undefined in this
        // branch, and a 2×2 quad straddling the band's end read the top mip
        // (the screen's average) as a one-row line.
        fragColor = textureLod(source, q / backdropSize, 0.0) * qt_Opacity;
        return;
    }
    float r = blurMax * s;
    // a vogel disk of r: read a mip as wide as the taps' spacing.
    float lod = max(0.0, log2(r * texelScale / sqrt(float(taps) * 0.5)));
    vec4 sum = vec4(0.0);
    for (int i = 0; i < taps; i++) {
        float k = float(i) + 0.5;
        float a = k * golden;
        vec2 o = vec2(cos(a), sin(a)) * r * sqrt(k / float(taps));
        // clamp to the output: past the bezel is more of the edge, not black.
        vec2 at = clamp(q + o, vec2(0.5), backdropSize - vec2(0.5));
        sum += textureLod(source, at / backdropSize, lod);
    }
    vec4 c = sum / float(taps);
    fragColor = vec4(c.rgb * (1.0 - veilMax * s), c.a) * qt_Opacity;
}
