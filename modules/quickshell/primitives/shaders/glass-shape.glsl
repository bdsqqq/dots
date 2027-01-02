// glass-shape.glsl
// the glass outline: shapes, their merge and the pour as one field, its slope
// and the bevel width along it.
//
// shared source: liquidglass.frag includes it, and niri compiles its own copy
// (../../../niri/niri-shell-glass.patch) to draw the same glass in its own frame.
// ../build-shaders.ts --check holds the two to each other. the licence and the
// uniforms it reads are in liquidglass.frag.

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
    if (count < 1.5) return max(bevelOf(rect0), 1.0);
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
