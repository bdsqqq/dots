#version 440
// googlass.frag
// level-3 glass for one expansion (../../docs/MATERIAL.md, "surfaces and
// stacks" and "materialize vs morph"): one field, the slot's rounded rect
// smooth-min'd with the moving card's (../../controlcenter/goo.ts gooField,
// which goo.test.ts pins; change them together), so the tile stretches into
// the card like liquid and one rim follows the whole outline. it refracts a
// live, blurred composite of the grid under it (`gridSource`, a
// ShaderEffectSource of levels 1-2 without the card) over the frozen
// backdrop, darkens only what's under the lens (`dim`), and drops a soft
// shadow from the same field. the bevel, Snell refraction, Fresnel, contact,
// glare and rim are liquidglass.frag's (and so the-best-liquid-glass's, MIT,
// see that file), on the clear tint; liquidglass.frag itself is untouched.
// compiled to googlass.frag.qsb by ../build-shaders.ts; ExpansionLayer.qml
// binds the uniforms.

#extension GL_GOOGLE_include_directive : require
#include "dither.glsl"

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // item size, logical px
    vec4 tail;          // the slot's rect in item coordinates
    vec4 card;          // the moving card's rect
    vec2 radii;         // tail radius, card radius (each capped at half its short side)
    float merge;        // smooth-min k between them; 0 = two separate outlines
    float optical;      // spring position clamped to 0..1: blur, dim
    vec2 origin;        // item's top-left in backdrop coordinates
    vec2 backdropSize;
    float hasBackdrop;
    vec2 gridOrigin;    // item's top-left in the grid capture's coordinates
    vec2 gridSize;      // the grid capture's extent, logical px
    float hasGrid;
    float blur;         // composite blur radius at optical 1, logical px
    float dim;          // extra veil under the open card at optical 1
    vec4 veil;          // clear veil, lift, unused, unused
    vec4 bevel;         // width = min(x, y × shortest side); thickness = z × width
    float refraction;
    float ior;
    vec4 rim;           // lit, bottom, quiet, veil damping
    float fresnel;
    float contact;
    float glare;
    float glareRadius;
    vec2 light;
    float shadow;
    float shadowRadius;
    vec2 shadowOffset;
};
layout(binding = 1) uniform sampler2D backdropSource;
layout(binding = 2) uniform sampler2D gridSource;

// Tokens.qml's edgeLight, edgeFrom, edgeFull and edgeGlow; frame.test.ts holds
// them to it.
const vec4 edgeLight = vec4(0.74, 0.68, 0.97, 0.16);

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

float field(vec2 p) {
    return smin(sdBox(p, tail, radii.x), sdBox(p, card, radii.y), merge);
}

vec2 grad(vec2 p) {
    float e = 0.75;
    return vec2(field(p + vec2(e, 0.0)) - field(p - vec2(e, 0.0)),
                field(p + vec2(0.0, e)) - field(p - vec2(0.0, e)));
}

// the bevel width: the nearer outline's, softly (liquidglass.frag bevelAt)
float bevelAt(vec2 p) {
    float dt = sdBox(p, tail, radii.x);
    float dc = sdBox(p, card, radii.y);
    float bt = min(bevel.x, bevel.y * min(tail.z, tail.w));
    float bc = min(bevel.x, bevel.y * min(card.z, card.w));
    float lo = min(dt, dc);
    float wt = exp(-(dt - lo) / 4.0), wc = exp(-(dc - lo) / 4.0);
    return max((wt * bt + wc * bc) / (wt + wc), 1.0);
}

vec3 backAt(vec2 p) {
    if (hasBackdrop < 0.5) return vec3(0.0);
    return texture(backdropSource, clamp((origin + p) / backdropSize, vec2(0.0), vec2(1.0))).rgb;
}

// levels 1-2 under the card (premultiplied, transparent in the gaps)
vec4 gridAt(vec2 p) {
    vec2 uv = (gridOrigin + p) / gridSize;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
    return texture(gridSource, uv);
}

// the composite the lens refracts: the grid over the backdrop, both blurred
// by one 3×3 tent (the capture is half-res, so linear taps cover the rest)
vec3 bgAt(vec2 p) {
    float r = blur * optical;
    if (r < 0.5) {
        vec4 g = hasGrid > 0.5 ? gridAt(p) : vec4(0.0);
        return g.rgb + backAt(p) * (1.0 - g.a);
    }
    vec3 acc = vec3(0.0);
    float wsum = 0.0;
    for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
            vec2 q = p + vec2(float(i), float(j)) * r * 0.5;
            float wgt = (i == 0 ? 2.0 : 1.0) * (j == 0 ? 2.0 : 1.0);
            vec4 g = hasGrid > 0.5 ? gridAt(q) : vec4(0.0);
            acc += (g.rgb + backAt(q) * (1.0 - g.a)) * wgt;
            wsum += wgt;
        }
    }
    return acc / wsum;
}

float shadowAt(vec2 p) {
    float d1 = field(p - shadowOffset);
    float s1 = 1.0 - smoothstep(-shadowRadius * 0.45, shadowRadius, d1);
    float d0 = field(p);
    float s0 = 1.0 - smoothstep(0.0, max(shadowRadius * 0.2, 1.5), d0);
    return clamp((s1 * s1 * 0.8 + s0 * 0.35) * shadow, 0.0, 1.0);
}

float prof(float x) {
    x = clamp(x, 0.0, 1.0);
    return pow(max(1.0 - pow(1.0 - x, 4.0), 0.0), 0.25);
}

vec3 shade(vec2 p, float dU, float v) {
    float dIn = max(-dU, 0.0);
    float w = bevelAt(p);
    float thickness = bevel.z * w;

    vec2 n2 = vec2(0.0);
    if (dIn < max(w, glareRadius * 3.0) + 2.0) {
        vec2 gr = grad(p);
        float gl = length(gr);
        if (gl > 1e-6) n2 = gr / gl;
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

    vec3 R0 = refract(vec3(0.0, 0.0, -1.0), N, 1.0 / ior);
    vec2 d0 = R0.xy / max(-R0.z, 0.06) * depth * refraction;

    vec3 raw = bgAt(p + d0);
    vec3 c = raw;

    float F0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
    float F = F0 + (1.0 - F0) * pow(1.0 - clamp(N.z, 0.0, 1.0), 3.0);
    float fa = clamp(F * fresnel, 0.0, 1.0);
    if (fa > 0.002) c = mix(c, backAt(p + n2 * (dIn * 1.6 + w * 0.35)), fa);

    if (contact > 0.001) {
        float dS = field(p + d0);
        float band = max(shadowRadius * 0.16, 2.0);
        float cs = dS < 0.0 ? exp(dS / band) : 1.0 - smoothstep(0.0, shadowRadius * 0.5, dS);
        cs = max(cs, exp(-dIn / max(band * 0.55, 1.2)) * 0.85);
        c *= 1.0 - clamp(cs * contact * 0.3, 0.0, 0.6);
    }

    float nl = dot(n2, light);
    float ang = pow(max(nl, 0.0), 2.6) + 0.55 * pow(max(-nl, 0.0), 2.6);
    float gla = clamp(ang * exp(-dIn / max(glareRadius, 0.5)) * glare, 0.0, 1.0);
    c = mix(c, raw * 1.2 + vec3(0.08), gla);
    if (hasBackdrop < 0.5) c = vec3(0.0);

    float lift = hasBackdrop > 0.5 ? veil.y * (1.0 - v) : 0.0;
    c = mix(clamp(c, 0.0, 1.0), vec3(1.0), lift) * (1.0 - v);

    float rimM = 1.0 - smoothstep(0.5, 1.0, max(-dU, 0.0));
    float rimA = max(rim.z, max(rim.x * pow(max(nl, 0.0), 4.0), rim.y * pow(max(n2.y, 0.0), 2.0)));
    vec3 face = c;
    c = mix(c, vec3(1.0), clamp(rimM * rimA * (1.0 - rim.w * v), 0.0, 1.0));
    // liquidglass.frag's edge light.
    float below = smoothstep(edgeLight.y, edgeLight.z, n2.y);
    float line = max(clamp(dU + 1.5, 0.0, 1.0), edgeLight.w * exp(-max(-dU, 0.0) / 1.5));
    float a = edgeLight.x * below * line * (1.0 - v * v);
    c = max(c, face + a * (1.0 - dot(face, vec3(0.2126, 0.7152, 0.0722))));
    return clamp(c, 0.0, 1.0);
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    float dU = field(p);
    float sh = dU > -2.0 ? shadowAt(p) : 0.0;
    vec4 col = vec4(0.0, 0.0, 0.0, sh);
    if (dU < 1.0) {
        float cov = clamp(0.5 - dU, 0.0, 1.0);
        // the local dim: the clear veil, deepened under the card as it opens
        float v = 1.0 - (1.0 - veil.x) * (1.0 - dim * optical);
        col = mix(col, vec4(shade(p, dU, v), 1.0), cov);
    }
    fragColor = dithered(col * qt_Opacity, gl_FragCoord.xy);
}
