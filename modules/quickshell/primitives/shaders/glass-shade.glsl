// glass-shade.glsl
// the glass itself, over `bgAt`, which whoever includes this defines: shadow,
// veil, refraction, contact, glare, rim and edge light.
//
// shared source: liquidglass.frag includes it, and niri compiles its own copy
// (../../../niri/niri-shell-glass.patch) to draw the same glass in its own frame.
// ../build-shaders.ts --check holds the two to each other. the licence and the
// uniforms it reads are in liquidglass.frag.

// soft drop shadow plus a tight dark contour hugging the edge
float shadowAt(vec2 p) {
    if (shadow <= 0.0) return 0.0;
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

// this deep the glass is flat: no bevel is wider than bevel.x, and the glare
// and the rim are gone. a bit deeper than where shade last asks for a slope, as
// a blended bevel can come out a rounding error wider.
float flatFrom() {
    return max(max(bevel.x, 1.0), glareRadius * 3.0) + 2.01;
}

// shade's bevel math is mirrored by bevelSample in ../frame.test.ts, which
// pins it smooth across a merged join; change them together.
vec3 shade(vec2 p, float dU, float v, float m) {
    float dIn = max(-dU, 0.0);
    // most of a panel: one sample, under the contact shade and the veil. the rest
    // would come to the same there, so nothing shows where it starts.
    bool isFlat = dIn >= flatFrom();
    float w = isFlat ? 1.0 : bevelAt(p);
    float thickness = bevel.z * w;

    vec2 n2 = vec2(0.0);
    if (!isFlat && dIn < max(w, glareRadius * 3.0) + 2.0) {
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
    vec2 d0 = vec2(0.0);
    if (!isFlat) {
        vec3 R0 = refract(vec3(0.0, 0.0, -1.0), N, 1.0 / ior);
        d0 = R0.xy / max(-R0.z, 0.06) * depth * refraction * m;
    }

    vec3 raw = bgAt(p + d0);
    vec3 c = raw;

    // fresnel: content just outside the edge, folded into the grazing rim
    float F0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
    float cosT = clamp(N.z, 0.0, 1.0);
    float F = F0 + (1.0 - F0) * pow(1.0 - cosT, 3.0);
    float fa = clamp(F * fresnel * m, 0.0, 1.0);
    if (!isFlat && fa > 0.002) {
        vec3 env = bgAt(p + n2 * (dIn * 1.6 + w * 0.35));
        c = mix(c, env, fa);
    }

    // contact shade refracted into the bevel: a thin darker ring at the edge
    if (contact > 0.001) {
        float dS = isFlat ? dU : mapAll(p + d0);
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
    if (isFlat) return clamp(c, 0.0, 1.0);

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
