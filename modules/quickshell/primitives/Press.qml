// Press.qml
// interactive glass under a finger: springs toward a swell on touch-down and
// back past rest on release, so a quick tap still shows and a re-press
// mid-bounce picks it up where it is. bind a paint item's `scale` to `scaling`;
// keep the MouseArea outside it, so hits and layout stay put. Apple's
// interactive Liquid Glass reacts "by scaling, bouncing, and shimmering"
// (https://developer.apple.com/videos/play/wwdc2025/323/?time=1171).
//
// @prop pressed - the finger is down
// @prop w, h - the painted size: small controls swell more (fluid.ts pressScale)
// @prop scaling - read-only; Tokens pressSwell sets its size and direction

import QtQuick
import "../design" as Design
import "FrameLogic.js" as Logic

Fluid {
    id: root

    property bool pressed: false
    property real w: 0
    property real h: 0
    readonly property real scaling: 1 + (Logic.pressScale(w, h, Design.Theme.t.pressSwell) - 1) * position

    tuning: Design.Theme.t.fluidPress
    onPressedChanged: to(pressed ? 1 : 0)
}
