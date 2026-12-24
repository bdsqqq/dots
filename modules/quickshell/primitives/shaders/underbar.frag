#version 440
// underbar.frag
// a panel's way under the bar (../UnderBar.qml): the `fade` px of the panel about
// the strip's lower edge, blurring and going to nothing upward, so it sinks into
// the bar's blur instead of ending in a line.
// ../center.ts underBar is the reference for the curve. compiled to
// underbar.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;      // the source: `fade` px and what the blur reads below them
    float fade;     // the px it takes, all of this item
    float blurMax;  // the radius where nothing is left of it
    float fades;    // 0: it only blurs, the bar over it does the rest
};
layout(binding = 1) uniform sampler2D source;

const int taps = 16;
const float golden = 2.39996323;

void main() {
    vec2 p = qt_TexCoord0 * vec2(size.x, fade);
    float u = clamp(p.y / fade, 0.0, 1.0);
    float shown = u * u * (3.0 - 2.0 * u);
    if (shown >= 1.0) {
        fragColor = textureLod(source, p / size, 0.0) * qt_Opacity;
        return;
    }
    float r = blurMax * (1.0 - shown);
    vec4 sum = vec4(0.0);
    for (int i = 0; i < taps; i++) {
        float k = float(i) + 0.5;
        float a = k * golden;
        sum += textureLod(source, (p + vec2(cos(a), sin(a)) * r * sqrt(k / float(taps))) / size, 0.0);
    }
    fragColor = sum / float(taps) * mix(1.0, shown, fades) * qt_Opacity;
}
