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

#include "glass-shape.glsl"

vec3 bgAt(vec2 p) {
    if (hasBackdrop < 0.5) return vec3(0.0);
    vec2 uv = clamp((origin + p) / backdropSize, vec2(0.0), vec2(1.0));
    // Round at the full output first, before shifting to tile-local texels.
    return texture(backdropSource, uv * sampleUV.xy + sampleUV.zw).rgb;
}

#include "glass-shade.glsl"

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
