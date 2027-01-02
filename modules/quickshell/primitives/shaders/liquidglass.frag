#version 440
// liquidglass.frag
// liquid glass over a frozen backdrop: up to five rounded rects with
// per-corner radii, optionally merged by a smooth minimum into one body, a
// bevel near the edge that refracts (and past the shape's middle, mirrors)
// what's behind it, one veil over face and bevel alike (stained, clear, or a
// fade between two points), a white hairline rim and a soft shadow outside.
// see ../../docs/MATERIAL.md, "material contract". compiled to
// liquidglass.frag.qsb by ../build-shaders.ts; LiquidGlass.qml binds the
// uniforms. smin, sdRR, veilAt, finish and the rim mirror smoothMin,
// roundedBoxDistance, veilAt/edgeVeilAt, finishGlass, rimAlpha and bridgeRim in ../glass.ts, whose
// tests pin them; change them together.
//
// ported from the-best-liquid-glass's js/shaders.js at 6ee84fc
// (https://github.com/lzq20121022-tech/the-best-liquid-glass): sdRR, the
// gradient, shadowAt, prof and shade (Snell refraction, Fresnel, contact ring,
// glare, rim) and the smooth-min merge. dropped: frost, dispersion, jelly, tint,
// sprites.
// noInvert is off, so rim pixels may sample past the middle and flip.
//
// MIT License
//
// Copyright (c) 2026 lzq20121022-tech
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

#extension GL_GOOGLE_include_directive : require
#include "dither.glsl"

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// all lengths in logical px. the item is the shapes' union grown by the spec's
// spill on every side, so the shadow and the Fresnel samples have room outside.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // item size
    float count;        // live shapes, 1..5; rectN/radiiN past it are unused
    vec4 rect0;         // x, y, width, height in item coordinates
    vec4 rect1;
    vec4 rect2;
    vec4 rect3;
    vec4 rect4;
    vec4 radii0;        // topLeft, topRight, bottomRight, bottomLeft
    vec4 radii1;
    vec4 radii2;
    vec4 radii3;
    vec4 radii4;
    float merge;        // smooth-min k: edges closer than merge / 2 join; 0 = plain min
    vec2 origin;        // item's top-left in backdrop coordinates
    vec2 backdropSize;  // backdrop extent in logical px
    vec4 sampleUV;      // full-output UV to the provider's tile
    float hasBackdrop;  // 0: no snapshot, draw the face over black
    vec4 tintRamp;      // veil ramp endpoints in item px: from.xy, to.xy
    vec4 tintVeil;      // start veil, end veil, base lift, inset lift
    vec4 tintEdges;     // bezel bleed fade lengths: left, top, right, bottom; 0 = free, all 0 = the ramp
    vec4 tintContact;   // the contact rect the edges measure from: x0, y0, x1, y1
    vec4 tintBridge;    // a panel hanging from this glass: span x0, x1, shoulder taper, on (0 = none)
    vec4 bevel;         // per shape: width = min(x, y × shortest side); thickness = z × width; w unused
    float refraction;   // refraction multiplier
    float ior;
    vec4 rim;           // white inner rim alpha: lit (top-left), bottom, quiet sides, veil damping
    float fresnel;
    float contact;      // darkening ring just inside the edge
    float glare;
    float glareRadius;
    vec2 light;         // unit 2d light direction, y down
    float shadow;
    float shadowRadius;
    vec2 shadowOffset;
    float progress;     // materialize 0..1: lens, highlights, rim, shadow and veil ramp from none to full
    // a drop hanging from the top bezel, joined to the shapes by a plain min
    // (../../launcher/droplet.ts; pourFrom.z = 0: none, and nothing else changes)
    vec4 pourDrop;      // x, y, radius, the neck's half width, in output px
    vec4 pourNeck;      // root x, tear, smooth-min k at the bezel, and at the drop
    vec3 pourFrom;      // the output's origin in item px, on
    float pourLean;     // px its foot trails it, signed the way it goes; 0: none, and the field is as without it
    vec4 edgeLight;     // siri's line along the bottom: strength (0 = none), the normal's y where it starts and is full, glow inside it
};
layout(binding = 1) uniform sampler2D backdropSource;

// rounded box, per-corner radius picked by quadrant (sdRR at n = 2). a
// negative radius cuts a disk of that radius centred on the corner out of the
// whole box instead: a reverse arc (glass.ts hangingStack).
float sdRR(vec2 q, vec2 h, vec4 r4) {
    float r = q.x < 0.0 ? (q.y < 0.0 ? r4.x : r4.w) : (q.y < 0.0 ? r4.y : r4.z);
    r = clamp(r, 0.0, min(h.x, h.y));
    vec2 d = abs(q) - h + r;
    float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
    float m = 2.0 * min(h.x, h.y);
    if (r4.x < 0.0) dist = max(dist, min(-r4.x, m) - length(q - vec2(-h.x, -h.y)));
    if (r4.y < 0.0) dist = max(dist, min(-r4.y, m) - length(q - vec2(h.x, -h.y)));
    if (r4.z < 0.0) dist = max(dist, min(-r4.z, m) - length(q - h));
    if (r4.w < 0.0) dist = max(dist, min(-r4.w, m) - length(q - vec2(-h.x, h.y)));
    return dist;
}

float sdShape(vec2 p, vec4 rect, vec4 r4) {
    vec2 h = rect.zw * 0.5;
    return sdRR(p - rect.xy - h, h, r4);
}

// polynomial smooth minimum: within k of each other, two fields pull in by up
// to k / 4, so a gap under k / 2 closes with a neck
float smin(float a, float b, float k) {
    if (k <= 0.0) return min(a, b);
    float h = max(k - abs(a - b), 0.0);
    return min(a, b) - h * h / (4.0 * k);
}

float segment(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    float len2 = dot(d, d);
    float t = len2 > 1e-6 ? clamp(dot(p - a, d) / len2, 0.0, 1.0) : 0.0;
    return length(p - a - d * t);
}

// the neck and the drop, and the two leaning; then with the bezel (from 1px off
// screen, so its edge isn't drawn). droplet.ts `dropBody`, `dropLeant` and
// `dropField` are the same, and its tests pin them; change them together.
float pourBody(vec2 p) {
    vec2 a = vec2(pourNeck.x, 0.0);
    vec2 part = (pourDrop.xy - a) * ((1.0 - pourNeck.y) * 0.5);
    float n = min(segment(p, a, a + part), segment(p, pourDrop.xy, pourDrop.xy - part)) - pourDrop.w;
    return smin(n, length(p - pourDrop.xy) - pourDrop.z, pourNeck.w);
}

float pourLeant(vec2 p) {
    float way = pourLean < 0.0 ? -1.0 : 1.0;
    float lay = 1.0 - min(p.y / max(pourDrop.y + pourDrop.z, 1.0), 1.0);
    float tail = abs(pourLean) * lay * lay;
    float flare = max(pourNeck.z * 0.5, 1.0);
    float wide = 2.0 * (pourDrop.z + pourNeck.z * 0.5);
    float past = (p.x - pourDrop.x) * way - pourDrop.z;
    float back = wide / (wide + tail);
    p.x = pourDrop.x + way * (pourDrop.z + back * past - ((flare + tail) / flare - back) * smin(-past, 0.0, 8.0));
    return pourBody(p);
}

float pourField(vec2 p) {
    if (abs(pourLean) <= 0.01) return smin(p.y + 1.0, pourBody(p), pourNeck.z);
    vec2 h = vec2(6.0, 0.0);
    vec2 v = vec2(0.0, 0.5);
    float slope = length(vec2((pourLeant(p + h) - pourLeant(p - h)) / 12.0, pourLeant(p + v) - pourLeant(p - v)));
    float by = smoothstep(0.01, 2.0, abs(pourLean));
    return smin(p.y + 1.0, pourLeant(p) / mix(1.0, max(smin(slope, 3.0, 1.0), 0.4), by), pourNeck.z);
}

// one field for the whole stack: fill, normals, contact, shadow and rim all
// read it, so merged shapes share one outline. unrolled: no uniform arrays.
float mapAll(vec2 p) {
    float d = sdShape(p, rect0, radii0);
    if (count > 1.5) d = smin(d, sdShape(p, rect1, radii1), merge);
    if (count > 2.5) d = smin(d, sdShape(p, rect2, radii2), merge);
    if (count > 3.5) d = smin(d, sdShape(p, rect3, radii3), merge);
    if (count > 4.5) d = smin(d, sdShape(p, rect4, radii4), merge);
    if (pourFrom.z > 0.5) d = min(d, pourField(p - pourFrom.xy));
    return d;
}

// each shape's bevel width, from its own rect; glass.ts's bevelWidth
float bevelOf(vec4 rect) {
    return min(bevel.x, bevel.y * min(rect.z, rect.w));
}

// the bevel width at p: each live shape's, weighted by how near its outline
// is (softmin over 4px), so it doesn't jump where merged shapes meet.
// glass.ts's blendBevel.
float bevelAt(vec2 p) {
    float d[5];
    float b[5];
    d[0] = sdShape(p, rect0, radii0); b[0] = bevelOf(rect0);
    d[1] = sdShape(p, rect1, radii1); b[1] = bevelOf(rect1);
    d[2] = sdShape(p, rect2, radii2); b[2] = bevelOf(rect2);
    d[3] = sdShape(p, rect3, radii3); b[3] = bevelOf(rect3);
    d[4] = sdShape(p, rect4, radii4); b[4] = bevelOf(rect4);
    int n = int(count + 0.5);
    float lo = d[0];
    for (int i = 1; i < 5; i++) if (i < n) lo = min(lo, d[i]);
    float sw = 0.0, sb = 0.0;
    for (int i = 0; i < 5; i++) {
        if (i >= n) break;
        float wt = exp(-(d[i] - lo) / 4.0);
        sw += wt;
        sb += wt * b[i];
    }
    return max(sb / sw, 1.0);
}

vec2 grad(vec2 p) {
    float e = 0.75;
    return vec2(mapAll(p + vec2(e, 0.0)) - mapAll(p - vec2(e, 0.0)),
                mapAll(p + vec2(0.0, e)) - mapAll(p - vec2(0.0, e)));
}

vec3 bgAt(vec2 p) {
    if (hasBackdrop < 0.5) return vec3(0.0);
    vec2 uv = clamp((origin + p) / backdropSize, vec2(0.0), vec2(1.0));
    // Round at the full output first, before shifting to tile-local texels.
    return texture(backdropSource, uv * sampleUV.xy + sampleUV.zw).rgb;
}

// soft drop shadow plus a tight dark contour hugging the edge
float shadowAt(vec2 p) {
    float d1 = mapAll(p - shadowOffset);
    float s1 = 1.0 - smoothstep(-shadowRadius * 0.45, shadowRadius, d1);
    float d0 = mapAll(p);
    float s0 = 1.0 - smoothstep(0.0, max(shadowRadius * 0.2, 1.5), d0);
    return clamp((s1 * s1 * 0.8 + s0 * 0.35) * shadow, 0.0, 1.0);
}

// convex squircle height profile across the bevel, 0 at the edge, 1 inside
float prof(float x) {
    x = clamp(x, 0.0, 1.0);
    return pow(max(1.0 - pow(1.0 - x, 4.0), 0.0), 0.25);
}

// black over the pixel, at the undisplaced pixel, mixed late (t^2.5). with
// attached edges (bezel bleed), t is the smallest distance / length over
// them, so a corner stays black on either edge. else the tint's ramp, t
// clamped; coincident endpoints keep the start value.
float veilAt(vec2 p) {
    if (max(max(tintEdges.x, tintEdges.y), max(tintEdges.z, tintEdges.w)) > 0.0) {
        vec4 dist = vec4(p.x - tintContact.x, p.y - tintContact.y, tintContact.z - p.x, tintContact.w - p.y);
        vec4 te = clamp(dist / max(tintEdges, vec4(1e-6)), 0.0, 1.0);
        te = mix(vec4(1.0), te, step(vec4(1e-6), tintEdges));
        float t = min(min(te.x, te.y), min(te.z, te.w));
        // black through a hanging panel's span, back to the edge fade over the taper
        if (tintBridge.w > 0.5) t = min(t, clamp(max(max(tintBridge.x - p.x, p.x - tintBridge.y), 0.0) / tintBridge.z, 0.0, 1.0));
        return clamp(mix(tintVeil.x, tintVeil.y, pow(t, 2.5)), 0.0, 1.0);
    }
    vec2 ab = tintRamp.zw - tintRamp.xy;
    float len2 = dot(ab, ab);
    float t = len2 > 1e-6 ? clamp(dot(p - tintRamp.xy, ab) / len2, 0.0, 1.0) : 0.0;
    return clamp(mix(tintVeil.x, tintVeil.y, pow(t, 2.5)), 0.0, 1.0);
}

// materialize (docs/MATERIAL.md, "materialize vs morph"): optical progress,
// clamped; a null source shows the black fallback directly.
float opticalProgress() {
    return hasBackdrop > 0.5 ? clamp(progress, 0.0, 1.0) : 1.0;
}

// the veil at progress m: free glass ramps from none, but attached seams
// (bezel bleed) stay black. frame.test.ts's materialVeil mirrors it.
float materialVeil(vec2 p, float m) {
    float v = veilAt(p);
    bool attached = max(max(tintEdges.x, tintEdges.y), max(tintEdges.z, tintEdges.w)) > 0.0;
    return attached ? v : v * m;
}

// shade's bevel math is mirrored by bevelSample in ../frame.test.ts, which
// pins it smooth across a merged join; change them together.
vec3 shade(vec2 p, float dU, float v, float m) {
    float dIn = max(-dU, 0.0);
    float w = bevelAt(p);
    float thickness = bevel.z * w;

    vec2 n2 = vec2(0.0);
    if (dIn < max(w, glareRadius * 3.0) + 2.0) {
        vec2 gr = grad(p);
        float gl = length(gr);
        if (gl > 1e-6) n2 = gr / gl;    // outward 2d normal
        // depth over slope: where two shapes join, smin sinks the field ~k/4
        // with almost no slope, which would read as a bevel along the seam.
        // outer edges have slope ~1 and keep their bevel.
        dIn /= max(gl / 1.5, 0.05);
    }
    float x = dIn / w;
    float hgt = 1.0, slope = 0.0;
    if (x < 1.0) {
        float xc = max(x, 0.002);
        hgt = prof(xc);
        float e = 0.002;
        float xa = max(xc - e, 0.0), xb = min(xc + e, 1.0);
        slope = (prof(xb) - prof(xa)) / (xb - xa) * thickness / w;
    }
    vec3 N = normalize(vec3(n2 * slope, 1.0));
    float depth = hgt * thickness;

    // snell: the ray bends inward; past the middle it samples the far side,
    // which is the mirrored rim
    vec3 I = vec3(0.0, 0.0, -1.0);
    vec3 R0 = refract(I, N, 1.0 / ior);
    vec2 d0 = R0.xy / max(-R0.z, 0.06) * depth * refraction * m;

    vec3 raw = bgAt(p + d0);
    vec3 c = raw;

    // fresnel: content just outside the edge, folded into the grazing rim
    float F0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
    float cosT = clamp(N.z, 0.0, 1.0);
    float F = F0 + (1.0 - F0) * pow(1.0 - cosT, 3.0);
    float fa = clamp(F * fresnel * m, 0.0, 1.0);
    if (fa > 0.002) {
        vec3 env = bgAt(p + n2 * (dIn * 1.6 + w * 0.35));
        c = mix(c, env, fa);
    }

    // contact shade refracted into the bevel: a thin darker ring at the edge
    if (contact > 0.001) {
        float dS = mapAll(p + d0);
        float band = max(shadowRadius * 0.16, 2.0);
        float cs = dS < 0.0 ? exp(dS / band) : 1.0 - smoothstep(0.0, shadowRadius * 0.5, dS);
        cs = max(cs, exp(-dIn / max(band * 0.55, 1.2)) * 0.85);
        c *= 1.0 - clamp(cs * contact * 0.3 * m, 0.0, 0.6);
    }

    // glare: a tight lift toward the light, tinted by the content below
    float nl = dot(n2, light);
    float ang = pow(max(nl, 0.0), 2.6) + 0.55 * pow(max(-nl, 0.0), 2.6);
    float gla = clamp(ang * exp(-dIn / max(glareRadius, 0.5)) * glare * m, 0.0, 1.0);
    c = mix(c, raw * 1.2 + vec3(0.08), gla);
    // no snapshot: nothing to refract or catch light, just black under the rim
    if (hasBackdrop < 0.5) c = vec3(0.0);

    // one veil over face and bevel: clamp, lift clear glass toward white (not
    // a null source), then darken. a stained bevel stays black over white.
    float lift = hasBackdrop > 0.5 ? tintVeil.z * (1.0 - v) * m : 0.0;
    c = mix(clamp(c, 0.0, 1.0), vec3(1.0), lift) * (1.0 - v);

    // last, a white 1px inner rim: brightest top-left and along the bottom,
    // quiet on the sides, mostly hidden by a dark veil. no wallpaper in it.
    // the top-left lobe falls as nl^4, so the straight top and left sides
    // (nl = .71) get lit × .25 = quiet, not more.
    float rimM = 1.0 - smoothstep(0.5, 1.0, max(-dU, 0.0));
    // no rim where a hanging panel continues the outline (glass.ts bridgeRim)
    if (tintBridge.w > 0.5) rimM *= 1.0 - smoothstep(tintBridge.x - 0.5, tintBridge.x + 0.5, p.x) * (1.0 - smoothstep(tintBridge.y - 0.5, tintBridge.y + 0.5, p.x));
    float rimA = max(rim.z, max(rim.x * pow(max(nl, 0.0), 4.0), rim.y * pow(max(n2.y, 0.0), 2.0)));
    vec3 face = c;
    c = mix(c, vec3(1.0), clamp(rimM * rimA * (1.0 - rim.w * v) * m, 0.0, 1.0));
    // the edge light, glass.ts `edgeLightAlpha`: white added over the content, so
    // the line keeps its colour, 1px wide with a soft glow inside. both sides of
    // it ramp over 1px, so it is as bright wherever it falls between pixels.
    // the veil dims it less than the content, as siri's; none on black.
    if (edgeLight.x > 0.0) {
        float below = smoothstep(edgeLight.y, edgeLight.z, n2.y);
        if (tintBridge.w > 0.5) below *= 1.0 - smoothstep(tintBridge.x - 0.5, tintBridge.x + 0.5, p.x) * (1.0 - smoothstep(tintBridge.y - 0.5, tintBridge.y + 0.5, p.x));
        float line = max(clamp(dU + 1.5, 0.0, 1.0), edgeLight.w * exp(-max(-dU, 0.0) / 1.5));
        float a = edgeLight.x * below * line * (1.0 - v * v) * m;
        c = max(c, face + a * (1.0 - dot(face, vec3(0.2126, 0.7152, 0.0722))));
    }
    return clamp(c, 0.0, 1.0);
}

void main() {
    if (count < 0.5) { fragColor = vec4(0.0); return; }
    vec2 p = qt_TexCoord0 * size;
    float m = opticalProgress();
    float dU = mapAll(p);
    float sh = dU > -2.0 ? shadowAt(p) * m : 0.0;
    vec4 col = vec4(0.0, 0.0, 0.0, sh);     // premultiplied
    if (dU < 1.0) {
        float cov = clamp(0.5 - dU, 0.0, 1.0);
        col = mix(col, vec4(shade(p, dU, materialVeil(p, m), m), 1.0), cov);
    }
    fragColor = dithered(col * qt_Opacity, gl_FragCoord.xy);
}
