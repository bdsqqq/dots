// Fingers.qml
// tells a surface each finger's landing and lift, one PointHandler per finger:
// a drag or tap handler sees one point, and after a second touch qt hands it
// the finger that is left as if it were new, with a press position of 0. it
// only watches, so whatever is pressed under it still gets the touch; put it
// on top, as a control may accept a touch before it reaches what is under it.
// count them with fluid.ts swipeDown / swipeUp.
//
// the handlers are remade on each showing, so none outlives its touch: one
// whose window goes away under the finger stays active for good.
//
// @prop showing - the surface is mapped
// @signal reset() - none is down: the surface just came or went
// @signal landed(x) - a finger came down, at this scene x
// @signal lifted() - one went up, or its touch was cancelled

import QtQuick

Item {
    id: root

    property bool showing: false
    signal reset()
    signal landed(real x)
    signal lifted()

    Instantiator {
        model: 10
        active: root.showing
        onActiveChanged: root.reset()
        delegate: PointHandler {
            parent: root
            onActiveChanged: if (active) root.landed(point.scenePosition.x); else root.lifted()
        }
    }
}
