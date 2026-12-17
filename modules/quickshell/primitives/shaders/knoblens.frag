#version 440
// knoblens.frag
// a control's track layer with its knob drawn in: outside the knob the track
// passes through; the knob is a white pill at rest and, as `glass` rises, a
// clear lens over the same track pixels, bent at the rim and flat in the
// middle, with a white specular rim and a soft shadow while it's glass.
// "the transparent liquid lens can be seen through to precisely observe the
// value underneath it" (WWDC25 219 @4:10). bound by ../KnobLens.qml as the
// layer.effect of a slider's or switch's track item, so it samples only that
// control's own pixels (never the window backdrop, never text). compiled to
// knoblens.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px of the layer item.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // layer item size
    vec4 lens;          // knob centre x, y, width, height
    float glass;        // 0 white pill .. 1 clear lens; may overshoot
    float bevel;        // rim band width where the lens bends
    float refraction;   // max outward sample offset at the edge, px
    float lift;         // faint white body under transparent track, at glass 1
    float rimAlpha;     // specular rim toward the top-left
    float shadow;       // shadow alpha at glass 1
    float shadowRadius;
    vec2 shadowOffset;
};
layout(binding = 1) uniform sampler2D source;   // premultiplied track layer

float sdPill(vec2 p, vec2 h) {
    float r = min(h.x, h.y);
    vec2 d = abs(p) - h + r;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

vec4 src(vec2 p) {
    return texture(source, clamp(p / size, vec2(0.0), vec2(1.0)));
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    vec2 h = max(lens.zw * 0.5, vec2(0.5));
    vec2 q = p - lens.xy;
    float d = sdPill(q, h);
    float g = clamp(glass, 0.0, 1.0);

    vec4 base = src(p);
    // shadow under the track, only while it's glass
    if (g > 0.001 && shadow > 0.0) {
        float ds = sdPill(q - shadowOffset, h);
        float s = 1.0 - smoothstep(-shadowRadius * 0.3, shadowRadius, ds);
        base += vec4(0.0, 0.0, 0.0, s * s * shadow * g) * (1.0 - base.a);
    }

    float cov = clamp(0.5 - d, 0.0, 1.0);
    if (cov <= 0.0) { fragColor = base * qt_Opacity; return; }

    // outward normal from the pill's gradient
    float e = 0.5;
    vec2 n = vec2(sdPill(q + vec2(e, 0.0), h) - sdPill(q - vec2(e, 0.0), h),
                  sdPill(q + vec2(0.0, e), h) - sdPill(q - vec2(0.0, e), h));
    n = length(n) > 1e-5 ? normalize(n) : vec2(0.0);

    // bend: strongest at the edge, gone past the rim band, so the middle
    // shows the value underneath unmagnified. samples outward: the rim
    // gathers the track just beyond the lens.
    float dIn = max(-d, 0.0);
    float t = clamp(dIn / max(bevel, 0.5), 0.0, 1.0);
    float bend = (1.0 - t) * (1.0 - t);
    vec4 lensCol = src(p + n * refraction * bend);
    // a faint glass body where the track is transparent, brighter near the rim
    float body = lift * (0.6 + 0.4 * bend);
    lensCol += vec4(body) * (1.0 - lensCol.a);
    // specular rim: a 1.5px line, brightest toward the top-left light
    float nl = dot(n, vec2(-0.7071, -0.7071));
    float rimBand = 1.0 - smoothstep(0.0, 1.5, dIn);
    float rimA = rimBand * rimAlpha * mix(0.35, 1.0, pow(max(nl, 0.0), 2.0))
               + rimBand * rimAlpha * 0.5 * pow(max(-nl, 0.0), 2.0);
    rimA = clamp(rimA, 0.0, 1.0);
    lensCol = lensCol * (1.0 - rimA) + vec4(rimA);

    vec4 knob = mix(vec4(1.0), lensCol, g);
    fragColor = mix(base, knob, cov) * qt_Opacity;
}
