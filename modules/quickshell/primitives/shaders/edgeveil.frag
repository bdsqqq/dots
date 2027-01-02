#version 440
// edgeveil.frag
// edgeblur.frag's darkening alone, as translucent black (premultiplied: rgb
// 0, alpha veil), with no sampler: whatever is under the surface shows
// through live and no capture is bound. the bar uses it over a fullscreen
// window, where its capture is frozen (../../Bar.qml, center.ts veilAlpha),
// and the notification center over niri's blur, and when no capture lands
// by the deadline (../../NotificationCenter.qml, center.ts seamFallback). the
// bands, corners and seam are edgeblur.frag's, the same math.
//
// `besides` > 0 (the center over niri's blur): the bar draws its top band itself,
// so this only adds what that lacks. through both of them one sees the same as
// through the darker of the two, whichever surface is on top or a frame late.
//
// `handoffBelow` > 0 (the bar as a veil while the center is open): from this
// backdrop y down, the right `handoffBand` px are the center's (its seam,
// edgeblur.frag `seamFade`), so the bar draws nothing there and the stacking
// order doesn't matter. compiled to edgeveil.frag.qsb by ../build-shaders.ts.

#extension GL_GOOGLE_include_directive : require
#include "dither.glsl"

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // this item's size; its right edge is the right bezel
    vec2 origin;        // this item's top-left on the output
    vec2 backdropSize;  // the output
    float band;         // the right band: fades to nothing this far in, 0 = off
    float progress;     // the right band's 0 closed .. 1 open
    float veilMax;      // the right band's darkening at the bezel
    float texelScale;   // physical px per logical px, for the corners' ramp and the dither
    float topBand;      // the top band, from the output's top edge, 0 = off
    float topVeilMax;   // its darkening at the top bezel
    float cornerRadius; // the output's corner cutouts, logical px, 0 = off
    float seamFade;     // > 0: the seam under a veiled bar
    float seamTop;      // the output's y it starts at, the strip's edge
    float besides;      // > 0: another surface draws the top band
    float handoffBelow; // the center's seam from this y down, 0 = off
    float handoffBand;  // its width from the right bezel
};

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

void main() {
    vec2 p = qt_TexCoord0 * size;
    vec2 q = p + origin;
    float sr = band > 0.0 ? smoothUnit(1.0 - max(0.0, size.x - p.x) / band) * clamp(progress, 0.0, 1.0) : 0.0;
    float st = topBand > 0.0 ? smoothUnit(1.0 - max(0.0, q.y) / topBand) : 0.0;
    float rv = veilMax * sr;
    float tv = topVeilMax * st;
    float a = max(rv, tv);
    if (seamFade > 0.0 && q.y >= seamTop) {
        // edgeblur.frag's seam with the window for the blur: a lerp at the
        // weight the bar's veil has faded by this row.
        float sv = topBand > 0.0 ? topVeilMax * smoothUnit(1.0 - max(0.0, seamTop) / topBand) : 0.0;
        float k = sv > 0.0 ? clamp(1.0 - tv / sv, 0.0, 1.0) : 1.0;
        a = 1.0 - (1.0 - k) * (1.0 - max(rv, sv)) - k * (1.0 - rv);
    }
    if (besides > 0.0) a = 1.0 - (1.0 - a) / (1.0 - tv);
    if (handoffBelow > 0.0 && q.y >= handoffBelow && size.x - p.x < handoffBand) a = 0.0;
    vec4 c = vec4(0.0, 0.0, 0.0, a);
    fragColor = dithered(mix(c, vec4(0.0, 0.0, 0.0, 1.0), cornerCover(q)) * qt_Opacity, q * texelScale);
}
