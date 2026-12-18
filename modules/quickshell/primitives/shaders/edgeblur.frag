#version 440
// edgeblur.frag
// the progressive edge blur behind the notification center
// (../../NotificationCenter.qml, right bezel) and the bar (../../Bar.qml, top
// bezel): one pass over the live capture, blurring and darkening it
// progressively from a bezel. two bands, either may be 0 (off): the right one
// (`band`, scaled by `progress`) and the top one (`topBand`, static: the
// bar's). per band t = distance from its edge / band, s = S(1 − t); the pass
// takes the larger radius (blurMax × s) and the larger darkening (veilMax ×
// s), rgb × (1 − veil). at a band's inner edge s = 0 and the pass reads the
// backdrop unchanged, so it meets the desktop without a seam, and the center
// reproduces the bar's top band exactly where it covers the bar. ../center.ts
// edgeAt/edgeMix are the reference for this math. compiled to
// edgeblur.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // this item's size; its right edge is the right bezel
    vec2 origin;        // this item's top-left in the backdrop
    vec2 backdropSize;  // the backdrop (the whole output)
    float band;         // the right band: fades to nothing this far in, 0 = off
    float progress;     // the right band's 0 closed .. 1 open
    float blurMax;      // the right band's radius at the bezel
    float veilMax;      // the right band's darkening at the bezel
    float texelScale;   // physical px per logical px, for the mip level
    float topBand;      // the top band, from the backdrop's top edge, 0 = off
    float topBlurMax;   // its radius at the top bezel
    float topVeilMax;   // its darkening at the top bezel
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
    vec2 q = p + origin;
    float sr = band > 0.0 ? smoothUnit(1.0 - max(0.0, size.x - p.x) / band) * clamp(progress, 0.0, 1.0) : 0.0;
    float st = topBand > 0.0 ? smoothUnit(1.0 - max(0.0, q.y) / topBand) : 0.0;
    float r = max(blurMax * sr, topBlurMax * st);
    float veil = max(veilMax * sr, topVeilMax * st);
    if (r < 0.05 && veil < 0.002) {
        // an explicit level: implicit derivatives are undefined in this
        // branch, and a 2×2 quad straddling the band's end read the top mip
        // (the screen's average) as a one-row line.
        fragColor = textureLod(source, q / backdropSize, 0.0) * qt_Opacity;
        return;
    }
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
    fragColor = vec4(c.rgb * (1.0 - veil), c.a) * qt_Opacity;
}
