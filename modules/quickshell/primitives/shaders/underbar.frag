#version 440
// underbar.frag
// a panel's way under the bar (../UnderBar.qml): the panel's own layer, drawn
// as it is but for `fade` px from the top, where it blurs and goes to nothing,
// so it sinks into the bar's blur instead of ending at the edge of its window.
// ../center.ts underBar is the reference for the curve. compiled to
// underbar.frag.qsb by ../build-shaders.ts.

layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

// lengths in logical px.
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    vec2 size;      // the panel's window
    float fade;     // the px it takes, from the top
    float blurMax;  // the radius where nothing is left of it
};
layout(binding = 1) uniform sampler2D source;

const int taps = 16;
const float golden = 2.39996323;

void main() {
    vec2 p = qt_TexCoord0 * size;
    float u = clamp(p.y / fade, 0.0, 1.0);
    float shown = u * u * (3.0 - 2.0 * u);
    if (shown >= 1.0) {
        fragColor = textureLod(source, qt_TexCoord0, 0.0) * qt_Opacity;
        return;
    }
    float r = blurMax * (1.0 - shown);
    vec4 sum = vec4(0.0);
    for (int i = 0; i < taps; i++) {
        float k = float(i) + 0.5;
        float a = k * golden;
        sum += textureLod(source, (p + vec2(cos(a), sin(a)) * r * sqrt(k / float(taps))) / size, 0.0);
    }
    fragColor = sum / float(taps) * shown * qt_Opacity;
}
