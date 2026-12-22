// dither.glsl
// the glass passes' last step before 8 bits, included by the fragment shaders
// here. a dark gradient a few hundred px long moves less than one 8-bit level
// per 10 px, so rounding alone draws it as visible bands; noise of one level,
// added first, turns each step into a mix of its two neighbours with the same
// average. ../dither.ts mirrors this and its tests pin it; change them
// together.
//
// the noise depends only on the pixel, never on time, so a still surface stays
// idle. interleaved gradient noise (Jorge Jimenez, "next generation post
// processing in Call of Duty: Advanced Warfare", siggraph 2014).

// -.435 .. .435: a value already on a level keeps it. the last .065 is for
// gpus that carry the output as a half float, a sixteenth of a level off.
float ditherNoise(vec2 pixel) {
    vec2 at = floor(pixel);
    return (fract(52.9829189 * fract(0.06711056 * at.x + 0.00583715 * at.y)) - 0.5) * 0.87;
}

// `c` is premultiplied, `pixel` a physical pixel of the output. colour moves
// by just under half a level, a partial alpha by twice that (over dark content
// the compositor rounds away half). neither moves further than it can both ways,
// so black, clear and opaque stay exact and the average doesn't shift.
vec4 dithered(vec4 c, vec2 pixel) {
    float n = ditherNoise(pixel);
    vec3 rgb = c.rgb + n * min(vec3(1.0 / 255.0), 2.0 * c.rgb);
    float a = c.a - n * 2.0 * min(1.0 / 255.0, min(c.a, 1.0 - c.a));
    return vec4(rgb, a);
}
