// UnderBar.qml
// what a panel draws, on its way under the bar (../Bar.qml): its last px blur
// and fade over the strip's lower edge (center.ts underBar), as the bar's own
// blur ends there, instead of being cut by the panel's window. the bar can't
// do it: niri keeps the shell's glass out of the capture it blurs.
//
// one offscreen layer of the window, there only while something is under the
// bar. at rest below it, or with no bar, the content draws straight.
//
// fill the panel's window with it. that starts `Logic.barUnder / 2` above the
// strip's lower edge.
//
// @prop crossed - something is drawn under the bar now

import QtQuick
import "FrameLogic.js" as Logic

Item {
    id: root

    property bool crossed: false

    layer.enabled: crossed
    layer.effect: ShaderEffect {
        readonly property size size: Qt.size(width, height)
        readonly property real fade: Logic.barUnder
        readonly property real blurMax: 8
        fragmentShader: Qt.resolvedUrl("shaders/underbar.frag.qsb")
    }
}
