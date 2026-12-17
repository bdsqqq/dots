#version 440
// scrolledge.frag
// the scroll edge effect (../../docs/MATERIAL.md, "scroll past the fold"):
// one pass over a live layer of a scrolling viewport, blurring and fading its
// premultiplied pixels as they slide under floating chrome or past a bare
// edge. per edge, b = S(hidden / 16) × S(1 − distance / band); the stronger
// edge wins. blur radius max(10b, a receding row's own radius over that
// pixel), then RGBA × (1 − .85b). ../scrolledge.ts is the
// reference for this math; ../ScrollEdge.qml binds it. compiled to
// scrolledge.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px of the viewport.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;          // viewport size
    vec2 hidden;        // scrollable px left above, below; 0 at a true end
    vec2 band;          // band depth at the top, bottom edge; 0 = no effect
    float texelScale;   // physical px per logical px, for the mip level
    // optional clip, in viewport px: up to two rounded rects joined by a
    // smooth minimum, as liquidglass.frag draws its lobes. count 0 = none.
    float clipCount;
    float clipMerge;
    vec4 clipRect0;     // x, y, w, h
    vec4 clipRect1;
    vec4 clipRadii0;    // tl, tr, br, bl
    vec4 clipRadii1;
    float bottomInset;  // px of the viewport below the visible clip edge
    // optional receding rows (../stack.ts): viewport top, bottom, blur radius.
    // a pixel inside one blurs by max(that radius, 10b), never both stacked.
    float rowCount;
    vec4 row0;
    vec4 row1;
};
layout(binding = 1) uniform sampler2D source;   // premultiplied, mipmapped

const float hiddenRamp = 16.0;
const float blurRadius = 10.0;
const float fadeAmount = 0.85;
const int taps = 24;
const float golden = 2.39996323;

float smoothUnit(float t) {
    float u = clamp(t, 0.0, 1.0);
    return u * u * (3.0 - 2.0 * u);
}

float edgeStrength(float h, float distance, float depth) {
    if (depth <= 0.0 || h <= 0.0) return 0.0;
    return smoothUnit(h / hiddenRamp) * smoothUnit(1.0 - distance / depth);
}

// liquidglass.frag's sdRR and smin, positive radii only.
float sdRR(vec2 q, vec2 h, vec4 r4) {
    float r = q.x < 0.0 ? (q.y < 0.0 ? r4.x : r4.w) : (q.y < 0.0 ? r4.y : r4.z);
    r = clamp(r, 0.0, min(h.x, h.y));
    vec2 d = abs(q) - h + r;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

float sdRect(vec2 p, vec4 rect, vec4 r4) {
    vec2 h = rect.zw * 0.5;
    return sdRR(p - rect.xy - h, h, r4);
}

float smin(float a, float b, float k) {
    if (k <= 0.0) return min(a, b);
    float h = max(k - abs(a - b), 0.0);
    return min(a, b) - h * h / (4.0 * k);
}

// 1 inside the clip, 0 outside, antialiased over a logical px.
float coverage(vec2 p) {
    if (clipCount < 0.5) return 1.0;
    float d = sdRect(p, clipRect0, clipRadii0);
    if (clipCount > 1.5) d = smin(d, sdRect(p, clipRect1, clipRadii1), clipMerge);
    return clamp(0.5 - d, 0.0, 1.0);
}

// outside the viewport is clipped content: transparent, not the edge pixel.
vec4 tap(vec2 p, float lod) {
    if (p.x < 0.0 || p.y < 0.0 || p.x > size.x || p.y > size.y) return vec4(0.0);
    return textureLod(source, p / size, lod);
}

bool inRow(float y, vec4 row) {
    return y >= row.x && y < row.y;
}

void main() {
    vec2 p = qt_TexCoord0 * size;
    float b = max(edgeStrength(hidden.x, p.y, band.x), edgeStrength(hidden.y, size.y - bottomInset - p.y, band.y));
    // where the row's own blur wins it reads only its own ink, as if blurred
    // alone over clear: never the row in front that covers its bottom.
    float own = 0.0;
    vec2 span = vec2(-1e6, 1e6);
    if (rowCount > 0.5 && inRow(p.y, row0)) { own = row0.z; span = row0.xy; }
    if (rowCount > 1.5 && inRow(p.y, row1) && row1.z > own) { own = row1.z; span = row1.xy; }
    if (b < 0.002 && own < 0.02) {
        fragColor = texture(source, qt_TexCoord0) * coverage(p) * qt_Opacity;
        return;
    }
    float r = max(blurRadius * b, own);
    if (blurRadius * b >= own) span = vec2(-1e6, 1e6);
    // a vogel disk of r: taps sit about r / sqrt(taps / 2) apart, so read a
    // mip that wide to fill the gaps instead of adding taps.
    float lod = max(0.0, log2(r * texelScale / sqrt(float(taps) * 0.5)));
    vec4 sum = vec4(0.0);
    for (int i = 0; i < taps; i++) {
        float k = float(i) + 0.5;
        float a = k * golden;
        vec2 o = vec2(cos(a), sin(a)) * r * sqrt(k / float(taps));
        vec2 q = p + o;
        if (q.y >= span.x && q.y < span.y) sum += tap(q, lod);
    }
    fragColor = sum / float(taps) * (1.0 - fadeAmount * b) * coverage(p) * qt_Opacity;
}
