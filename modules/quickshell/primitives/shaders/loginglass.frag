#version 440
// loginglass.frag
// the dark glass of the wake prompt, for the login screen that follows it. the
// light, the bevel and the way it gives are niri's wake_prompt.frag
// (../../../niri/niri-wake-prompt.patch), so the two look like one object;
// change them together. what differs: the body may be a capsule, for buttons
// and the field, and the ring is whole, since nothing is counted here.
//
// nothing of the screen is read, all light is made up. lengths are in radii of
// the ring's outer edge, around a body of 0.9.
// compiled to loginglass.frag.qsb by ../build-shaders.ts; ../../LoginGlass.qml
// binds the uniforms.

#extension GL_GOOGLE_include_directive : require
#include "dither.glsl"

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;      // item size, logical px
    vec2 lean;      // where it is pulled to, -1..1 across the body
    float radius;   // logical px
    float pixel;    // one physical pixel, logical px
    float depth;    // how far it is pressed in; below zero it swells
    float stretch;  // how much taller than wide
    float ring;     // brightness of the ring, 0 for none
    float light;    // brightness of the body
};

// from the capsule's spine.
vec2 fromSpine(vec2 p, vec2 reach) {
    return p - clamp(p, -reach, reach);
}

// the brightness of what a surface facing this way reflects.
float room(vec2 n) {
    // a window up on the left, and its light coming back through the glass at
    // the bottom right.
    vec2 w = mat2(0.78, 0.62, -0.62, 0.78) * (n - vec2(-0.44, -0.56));
    float window = exp(-w.x * w.x / 0.035 - w.y * w.y / 0.16);
    vec2 b = mat2(0.78, 0.62, -0.62, 0.78) * (n - vec2(0.42, 0.52));
    float back = exp(-b.x * b.x / 0.02 - b.y * b.y / 0.11);
    return 0.62 * window + 0.26 * back;
}

void main() {
    float px = pixel / radius;
    // never exactly the center, which has no direction.
    vec2 p = (qt_TexCoord0 - 0.5) * size / radius + 0.00001;
    vec2 reach = max(size / radius * 0.5 - 1.0, 0.0);
    // a long body gives as many px as a round one, not as much of its length.
    float give = 1.0 / (1.0 + max(reach.x, reach.y));

    vec2 q = p - lean * 0.045;
    float pull = length(lean);
    if (pull > 0.001) {
        vec2 dir = lean / pull;
        q += dir * dot(q, dir) * (1.0 / (1.0 + 0.05 * pull * give) - 1.0);
    }
    q *= vec2(1.0 + 0.035 * stretch * give, 1.0 - 0.035 * stretch);
    float body = 0.9 * (1.0 - 0.05 * depth);
    vec2 s = fromSpine(q, reach);
    float r = length(s);
    float inside = clamp((body - r) / px + 0.5, 0.0, 1.0);
    // however it wobbles, it stays within the ring.
    float outer = length(fromSpine(p, reach));
    inside *= clamp((0.975 - outer) / px + 0.5, 0.0, 1.0);

    float color = 0.0;
    if (inside > 0.0) {
        vec2 outDir = s / max(r, 0.0001);
        float edge = clamp((r / body - 0.8) / 0.2, 0.0, 1.0);

        // which way the surface faces: outwards at the bevel, into the dent
        // under the finger.
        vec2 n = outDir * edge * edge * 0.95 + s * 0.14;
        vec2 d = p - lean * 0.85 * (1.0 + reach);
        float dent = exp(-dot(d, d) / 0.16);
        n -= d * dent * depth * 1.9;

        // a face lit from above, darker where it is pressed.
        float face = 0.085 - 0.03 * q.y / body;
        face *= 1.0 - 0.45 * clamp(depth, 0.0, 1.0) * dent;
        // the bevel gets dark before the bright line around it.
        face *= 1.0 - 0.45 * edge * (1.0 - edge) * 4.0;

        float facing = dot(outDir, vec2(-0.6, -0.8));
        float lit = 0.12 + 0.46 * smoothstep(0.35, 1.0, facing)
            + 0.3 * smoothstep(0.55, 1.0, -facing);
        float lineWidth = max(0.006, 1.2 * px);
        float line = 1.0 - smoothstep(0.0, lineWidth, abs(body - r - lineWidth));

        color = (face + room(n) * (1.0 + 0.25 * depth) + line * lit) * light * inside;
    }

    float ringWidth = max(0.015, 2.0 / radius);
    float band = clamp((ringWidth * 0.5 - abs(outer - 1.0 + ringWidth * 0.5)) / px + 0.5, 0.0, 1.0);
    band *= step(0.001, ring);
    color = max(color, band * ring);

    vec4 c = vec4(vec3(clamp(color, 0.0, 1.0)), max(inside, band));
    fragColor = dithered(c, gl_FragCoord.xy) * qt_Opacity;
}
