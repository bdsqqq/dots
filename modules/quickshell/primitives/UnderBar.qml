// UnderBar.qml
// what a panel draws, on its way under the bar (../Bar.qml): its last px blur
// and fade over the strip's lower edge (center.ts underBar), as the bar's own
// blur ends there, instead of being cut there. the bar can't do it: niri keeps
// the shell's glass out of the capture it blurs.
//
// only those px are drawn offscreen, and only while something is under the bar;
// the rest of the panel draws straight, and at rest below the bar all of it.
//
// fill the panel's window with it and put what it draws into `body`.
//
// @prop edge - the strip's lower edge, px from the top of this
// @prop crossed - something is drawn under the bar now
// @prop fades - false: the bar is over the panel and fades it (../Bar.qml
//   `letsThrough`), so this only blurs; both would fade it twice
// @prop body - read-only: the parent for what is drawn, as large as this

import QtQuick
import "FrameLogic.js" as Logic

Item {
    id: root

    property real edge: 0
    property bool crossed: false
    property bool fades: true
    readonly property alias body: body
    readonly property real start: edge - Logic.barUnder / 2

    Item {
        id: below
        y: root.crossed ? root.start + Logic.barUnder : 0
        width: root.width
        height: root.height - y
        clip: root.crossed
        // it cuts what is drawn, not what is touched.
        containmentMask: QtObject {
            function contains(point: point): bool { return true }
        }
        Item {
            id: body
            y: -below.y
            width: root.width
            height: root.height
        }
    }
    ShaderEffect {
        y: root.start
        width: root.width
        height: Logic.barUnder
        visible: root.crossed
        readonly property real blurMax: 8
        // with the px below that the blur reads.
        readonly property size size: Qt.size(width, height + blurMax)
        readonly property real fade: height
        readonly property real fades: root.fades ? 1 : 0
        readonly property ShaderEffectSource source: ShaderEffectSource {
            sourceItem: root.crossed ? body : null
            sourceRect: Qt.rect(0, root.start, root.width, Logic.barUnder + 8)
        }
        fragmentShader: Qt.resolvedUrl("shaders/underbar.frag.qsb")
    }
}
