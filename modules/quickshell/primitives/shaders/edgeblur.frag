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
// `under` > 0 (the bar over a panel that passes under it): from the strip's
// lower edge down the pass gives way to what is really there, darkened as
// much, so a panel shows up gradually instead of being painted over with the
// desktop behind it (center.ts underBar).
//
// `cornerRadius` > 0: outside the output's rounded corners the pass paints
// the bezel, opaque black, antialiased like ../../ScreenCorners.qml
// (center.ts cornerCover), so the blur never tints the cutouts whichever
// layer is on top. `seamFade` > 0 (the center below the bar's strip while the
// bar is a veil over a fullscreen window, ./edgeveil.frag): the bar draws
// nothing in the center's band below its strip, and this pass lerps from the
// live window, darkened as at the strip, to its blur, at the weight the bar's
// own veil has faded by that row (center.ts seamWeight, seamLayer): the
// window's part is what the alpha lets through. the item's top row is the
// strip's edge. the translucent veil alone (no captured pixels) is
// ./edgeveil.frag, which binds no sampler. compiled to edgeblur.frag.qsb by
// ../build-shaders.ts.

#extension GL_GOOGLE_include_directive : require
#include "dither.glsl"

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
    float cornerRadius; // the output's corner cutouts, logical px, 0 = off
    float seamFade;     // > 0: the seam under a veiled bar, from the top row
    float sourceScaleX;
    float sourceScaleY;
    vec2 under;         // > 0: a panel under the bar shows through, from this row on, over so many px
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
    // a fractional scale can leave the output's last pixel centred past its
    // logical edge: that pixel is not the bezel.
    q = min(q, backdropSize - vec2(0.5 / texelScale));
    vec2 c = clamp(q, vec2(cornerRadius), backdropSize - vec2(cornerRadius));
    return clamp((length(q - c) - cornerRadius) * texelScale + 0.5, 0.0, 1.0);
}

// the last step: the corners, then the dither on the output's own pixels, so
// the bar's strip and the center below it share one pattern.
// `veil` is this row's: what is let through below the bar still gets it.
vec4 bezel(vec4 c, vec2 q, float veil) {
    if (under.y > 0.0) c = mix(c, vec4(0.0, 0.0, 0.0, veil), smoothUnit((q.y - under.x) / under.y));
    return dithered(mix(c, vec4(0.0, 0.0, 0.0, 1.0), cornerCover(q)) * qt_Opacity, q * texelScale);
}

// Preserve the full-output division before scaling. Dividing by the crop
// height directly changes which way some bilinear samples round.
vec2 captureUV(vec2 at) {
    return (at / backdropSize) * vec2(sourceScaleX, sourceScaleY) + vec2(1.0 - sourceScaleX, 0.0);
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    vec2 q = p + origin;
    float sr = band > 0.0 ? smoothUnit(1.0 - max(0.0, size.x - p.x) / band) * clamp(progress, 0.0, 1.0) : 0.0;
    float st = topBand > 0.0 ? smoothUnit(1.0 - max(0.0, q.y) / topBand) : 0.0;
    float rv = veilMax * sr;
    float tv = topVeilMax * st;
    // the bar's veil at its strip's edge (this item's top row), and how far
    // it has faded by this row: 0 at the strip, 1 at the band's end.
    float sv = topBand > 0.0 ? topVeilMax * smoothUnit(1.0 - max(0.0, origin.y) / topBand) : 0.0;
    float k = seamFade > 0.0 && sv > 0.0 ? clamp(1.0 - tv / sv, 0.0, 1.0) : 1.0;
    float r = max(blurMax * sr, topBlurMax * st) * k;
    // in the seam the blur is darkened by the right band alone, and the
    // window under (1 − k) of the pass by the larger of it and the strip's.
    float veil = seamFade > 0.0 ? rv : max(rv, tv);
    vec4 window = vec4(0.0, 0.0, 0.0, (1.0 - k) * max(rv, sv));
    if (r < 0.05 && veil < 0.002) {
        // an explicit level: implicit derivatives are undefined in this
        // branch, and a 2×2 quad straddling the band's end read the top mip
        // (the screen's average) as a one-row line.
        vec4 c = textureLod(source, captureUV(q), 0.0);
        fragColor = bezel(vec4(c.rgb * (1.0 - veil), c.a) * k + window, q, veil);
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
        sum += textureLod(source, captureUV(at), lod);
    }
    vec4 c = sum / float(taps);
    fragColor = bezel(vec4(c.rgb * (1.0 - veil), c.a) * k + window, q, veil);
}
