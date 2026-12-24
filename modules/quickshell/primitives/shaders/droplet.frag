#version 440
// droplet.frag
// the launcher's droplet while it hangs from the top bezel, and its neck going
// back to both ends as it tears off: one black field, no samplers.
// ../../launcher/droplet.ts `dropField` is the same field, and its tests pin
// it; change them together. compiled by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;      // item size, logical px
    vec2 origin;    // item's top left on the output
    float root;     // where the neck meets the bezel, x
    vec3 drop;      // centre and radius
    float neck;     // half width
    float tear;     // 0 whole, 1 gone
    float foot;     // smooth-min k at the bezel
    float shoulder; // and at the drop
    float rim;      // white hairline along the lower outline, alpha
};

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

float field(vec2 p) {
    vec2 a = vec2(root, 0.0);
    vec2 part = (drop.xy - a) * ((1.0 - tear) * 0.5);
    float n = min(segment(p, a, a + part), segment(p, drop.xy, drop.xy - part)) - neck;
    float k = shoulder * smoothstep(0.0, 0.6 * max(drop.z, 1.0), drop.y - p.y);
    return smin(p.y + 1.0, smin(n, length(p - drop.xy) - drop.z, k), foot);
}

void main() {
    vec2 p = qt_TexCoord0 * size + origin;
    float d = field(p);
    // the same edge as liquidglass.frag, which takes the outline over.
    float cov = clamp(0.5 - d, 0.0, 1.0);
    float down = field(p + vec2(0.0, 0.75)) - field(p - vec2(0.0, 0.75));
    float ny = clamp(down / 1.5, 0.0, 1.0);
    float line = (1.0 - smoothstep(0.5, 1.0, max(-d, 0.0))) * rim * ny * ny;
    fragColor = vec4(vec3(line), 1.0) * cov * qt_Opacity;
}
