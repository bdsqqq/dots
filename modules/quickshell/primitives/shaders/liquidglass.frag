#version 440
// liquidglass.frag
// dark liquid glass over a frozen backdrop: up to five rounded rects with
// per-corner radii, merged by a smooth minimum into one body, a bevel near the
// edge that refracts (and past the shape's middle, mirrors) what's behind it,
// a near-black veil, a hairline rim and a soft shadow outside. compiled to
// liquidglass.frag.qsb by ../build-shaders.ts; LiquidGlass.qml binds the
// uniforms. smin and sdRR mirror smoothMin and roundedBoxDistance in
// ../glass.ts, whose tests pin the join distances; change them together.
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
    float merge;        // smooth-min k: edges closer than merge / 2 join
    float inner;        // half the shortest shape side; caps the bevel
    vec2 origin;        // item's top-left in backdrop coordinates
    vec2 backdropSize;  // backdrop texture's extent in logical px
    float hasBackdrop;  // 0: no snapshot, draw the face over black
    float veil;         // black over the flat face
    float rimVeil;      // black over the bevel's outer edge
    float bezel;        // bevel width
    float thickness;    // glass height at the bevel's inner edge
    float refraction;   // refraction multiplier
    float ior;
    float rim;          // hairline highlight strength
    float rimWidth;
    float rimFar;       // highlight on the side facing away from the light
    float fresnel;
    float contact;      // darkening ring just inside the edge
    float glare;
    float glareRadius;
    vec2 light;         // unit 2d light direction, y down
    float shadow;
    float shadowRadius;
    vec2 shadowOffset;
};
layout(binding = 1) uniform sampler2D backdropSource;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// rounded box, per-corner radius picked by quadrant (sdRR at n = 2)
float sdRR(vec2 q, vec2 h, vec4 r4) {
    float r = q.x < 0.0 ? (q.y < 0.0 ? r4.x : r4.w) : (q.y < 0.0 ? r4.y : r4.z);
    r = min(r, min(h.x, h.y));
    vec2 d = abs(q) - h + r;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

float sdShape(vec2 p, vec4 rect, vec4 r4) {
    vec2 h = rect.zw * 0.5;
    return sdRR(p - rect.xy - h, h, r4);
}

// polynomial smooth minimum: within k of each other, two fields pull in by up
// to k / 4, so a gap under k / 2 closes with a neck
float smin(float a, float b, float k) {
    float h = max(k - abs(a - b), 0.0);
    return min(a, b) - h * h / (4.0 * k);
}

// one field for the whole stack: fill, normals, contact, shadow and rim all
// read it, so merged shapes share one outline. unrolled: no uniform arrays.
float mapAll(vec2 p) {
    float d = sdShape(p, rect0, radii0);
    if (count > 1.5) d = smin(d, sdShape(p, rect1, radii1), merge);
    if (count > 2.5) d = smin(d, sdShape(p, rect2, radii2), merge);
    if (count > 3.5) d = smin(d, sdShape(p, rect3, radii3), merge);
    if (count > 4.5) d = smin(d, sdShape(p, rect4, radii4), merge);
    return d;
}

vec2 grad(vec2 p) {
    float e = 0.75;
    return vec2(mapAll(p + vec2(e, 0.0)) - mapAll(p - vec2(e, 0.0)),
                mapAll(p + vec2(0.0, e)) - mapAll(p - vec2(0.0, e)));
}

vec3 bgAt(vec2 p) {
    if (hasBackdrop < 0.5) return vec3(0.0);
    vec2 uv = clamp((origin + p) / backdropSize, vec2(0.0), vec2(1.0));
    return texture(backdropSource, uv).rgb;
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

// shade's bevel math is mirrored by bevelSample in ../frame.test.ts, which
// pins it smooth across a merged join; change them together.
vec3 shade(vec2 p, float dU) {
    float dIn = max(-dU, 0.0);
    float w = clamp(bezel, 1.0, max(inner * 0.98, 1.0));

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
    vec2 d0 = R0.xy / max(-R0.z, 0.06) * depth * refraction;

    vec3 raw = bgAt(p + d0);
    float l = luma(raw);

    // near-black face; the bevel's outer edge lets more of the content through
    float v = mix(rimVeil, veil, smoothstep(0.0, 1.0, x));
    vec3 c = mix(raw, vec3(0.0), clamp(v, 0.0, 1.0));

    // fresnel: content just outside the edge, folded into the grazing rim
    float F0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
    float cosT = clamp(N.z, 0.0, 1.0);
    float F = F0 + (1.0 - F0) * pow(1.0 - cosT, 3.0);
    float fa = clamp(F * fresnel, 0.0, 1.0);
    if (fa > 0.002) {
        vec3 env = bgAt(p + n2 * (dIn * 1.6 + w * 0.35));
        c = mix(c, env * (1.0 - veil * 0.5), fa);
    }

    // contact shade refracted into the bevel: a thin darker ring at the edge
    if (contact > 0.001) {
        float dS = mapAll(p + d0);
        float band = max(shadowRadius * 0.16, 2.0);
        float cs = dS < 0.0 ? exp(dS / band) : 1.0 - smoothstep(0.0, shadowRadius * 0.5, dS);
        cs = max(cs, exp(-dIn / max(band * 0.55, 1.2)) * 0.85);
        c *= 1.0 - clamp(cs * contact * 0.3, 0.0, 0.6);
    }

    // glare: a tight lift toward the light, tinted by the content below
    float nl = dot(n2, light);
    float ang = pow(max(nl, 0.0), 2.6) + 0.55 * pow(max(-nl, 0.0), 2.6);
    float gla = clamp(ang * exp(-dIn / max(glareRadius, 0.5)) * glare, 0.0, 1.0);
    c = mix(c, raw * 1.2 + vec3(0.08), gla);

    // hairline rim, lit side and the opposite corner, coloured by content
    float rimM = 1.0 - smoothstep(rimWidth * 0.3, rimWidth, dIn);
    float rimA = mix(0.25, 1.0, pow(abs(nl), 1.6)) * (nl >= 0.0 ? 1.0 : rimFar);
    vec3 rimC = mix(vec3(0.85), raw, 0.5) + vec3(0.1) * l;
    c = mix(c, rimC, clamp(rimM * rimA * rim, 0.0, 1.0));
    return c;
}

void main() {
    if (count < 0.5) { fragColor = vec4(0.0); return; }
    vec2 p = qt_TexCoord0 * size;
    float dU = mapAll(p);
    float sh = dU > -2.0 ? shadowAt(p) : 0.0;
    vec4 col = vec4(0.0, 0.0, 0.0, sh);     // premultiplied
    if (dU < 1.0) {
        float cov = clamp(0.5 - dU, 0.0, 1.0);
        col = mix(col, vec4(shade(p, dU), 1.0), cov);
    }
    fragColor = col * qt_Opacity;
}
