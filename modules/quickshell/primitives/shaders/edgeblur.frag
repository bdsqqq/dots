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
// edgeAt/edgeMix are the reference for this math.
//
// `veilOnly` 1: no captured pixels, only the darkening as translucent black
// (premultiplied: rgb 0, alpha veil), so whatever is under the surface shows
// through live. the bar uses it over a fullscreen window, where its capture
// is frozen (center.ts veilAlpha). `cornerRadius` > 0: outside the output's
// rounded corners the pass paints the bezel, opaque black, antialiased like
// ../../ScreenCorners.qml (center.ts cornerCover), so the blur never tints
// the cutouts whichever layer is on top. `seamFade` > 0 (the center below
// the bar's strip while the bar is a veil): the pass fades in over the item's
// top seamFade px, radius and premultiplied colour × S(y / seamFade), so the
// live window under the bar's veil meets the blur without a step (center.ts
// seamWeight, seamLayer); the bar darkens there by its top band alone, so
// the rest of the pass is translucent black adding only what that leaves
// (center.ts seamHandoff), and with veilOnly the same remainder. `rightStop`
// > 0 (the bar as a veil): no right band from this y down, the center's from
// there on, so either surface on top darkens the window once. compiled to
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
    float veilOnly;     // 1: the darkening alone, no captured pixels
    float cornerRadius; // the output's corner cutouts, logical px, 0 = off
    float seamFade;     // fade the pass in over its top this many px, 0 = off
    float rightStop;    // no right band at or below this backdrop y, 0 = off
};
layout(binding = 1) uniform sampler2D source;   // the backdrop, mipmapped

const int taps = 20;
const float golden = 2.39996323;

float smoothUnit(float t) {
    float u = clamp(t, 0.0, 1.0);
    return u * u * (3.0 - 2.0 * u);
}

// 0 inside the output's rounded rect, 1 outside a corner's arc (the bezel).
float cornerCover(vec2 q) {
    if (cornerRadius <= 0.0) return 0.0;
    vec2 c = clamp(q, vec2(cornerRadius), backdropSize - vec2(cornerRadius));
    return clamp((length(q - c) - cornerRadius) * texelScale + 0.5, 0.0, 1.0);
}

vec4 bezel(vec4 c, vec2 q) {
    return mix(c, vec4(0.0, 0.0, 0.0, 1.0), cornerCover(q)) * qt_Opacity;
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    vec2 q = p + origin;
    float sr = band > 0.0 ? smoothUnit(1.0 - max(0.0, size.x - p.x) / band) * clamp(progress, 0.0, 1.0) : 0.0;
    if (rightStop > 0.0 && q.y >= rightStop) sr = 0.0;
    float st = topBand > 0.0 ? smoothUnit(1.0 - max(0.0, q.y) / topBand) : 0.0;
    float k = seamFade > 0.0 ? smoothUnit(p.y / seamFade) : 1.0;
    float r = max(blurMax * sr, topBlurMax * st) * k;
    float veil = max(veilMax * sr, topVeilMax * st);
    // the black this pass adds over a veiled bar's top band: its remainder.
    float tv = topVeilMax * st;
    float rest = seamFade > 0.0 ? max(0.0, (veil - tv) / max(1.0 - tv, 1e-4)) : veil;
    if (veilOnly > 0.5) {
        fragColor = bezel(vec4(0.0, 0.0, 0.0, rest), q);
        return;
    }
    vec4 under = vec4(0.0, 0.0, 0.0, (1.0 - k) * rest);
    if (r < 0.05 && veil < 0.002) {
        // an explicit level: implicit derivatives are undefined in this
        // branch, and a 2×2 quad straddling the band's end read the top mip
        // (the screen's average) as a one-row line.
        vec4 c = textureLod(source, q / backdropSize, 0.0);
        fragColor = bezel(vec4(c.rgb * (1.0 - veil), c.a) * k + under, q);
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
    fragColor = bezel(vec4(c.rgb * (1.0 - veil), c.a) * k + under, q);
}
