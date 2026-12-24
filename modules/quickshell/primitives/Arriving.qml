// Arriving.qml
// what a Slide with `near` set moves, drawn as far as it has arrived: scaled
// about the edge it belongs to, transparent and blurred, all by `slide.there`.
// place it by `slide.offset`, which reads the same.
//
// the blur is one offscreen layer, there only while `there` moves; at rest, and
// under a finger, the content draws straight.
//
// @prop slide - the primitives/Slide.qml
// @prop edge - Item.Top or Item.Right

import QtQuick
import QtQuick.Effects
import "../design" as Design

Item {
    id: root

    required property var slide
    property int edge: Item.Top
    readonly property real shown: slide.there.progress

    opacity: shown
    scale: Design.Theme.t.layerScale + (1 - Design.Theme.t.layerScale) * shown
    transformOrigin: edge
    layer.enabled: Design.Theme.t.layerBlur > 0 && shown > 0 && shown < 1
    layer.effect: MultiEffect {
        blurEnabled: true
        blurMax: Design.Theme.t.layerBlur
        blur: 1 - root.shown
    }
}
