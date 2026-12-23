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
// @signal landed(x, y) - a finger came down, at this scene point
// @signal moved(x, y) - one that is down moved there
// @signal lifted(released) - one went up; false: its touch was cancelled

import QtQuick

Item {
    id: root

    property bool showing: false
    signal reset()
    signal landed(real x, real y)
    signal moved(real x, real y)
    signal lifted(bool released)

    // the root's: a handler may be gone, with its window, by the time it runs.
    function sweep(): void {
        for (let i = 0; i < handlers.count; i++) {
            const finger = handlers.objectAt(i)
            if (finger && !finger.active) finger.up(false)
        }
    }

    Instantiator {
        id: handlers
        model: 10
        active: root.showing
        onActiveChanged: root.reset()
        delegate: PointHandler {
            property bool down: false
            parent: root
            onActiveChanged: {
                if (active) {
                    down = true
                    root.landed(point.scenePosition.x, point.scenePosition.y)
                }
                // a release reports its ungrab next, in this same event.
                else Qt.callLater(root.sweep)
            }
            onPointChanged: if (active && down) root.moved(point.scenePosition.x, point.scenePosition.y)
            onGrabChanged: (transition, point) => {
                if (transition === PointerDevice.UngrabPassive || transition === PointerDevice.UngrabExclusive) up(point.state === EventPoint.Released)
                else if (transition === PointerDevice.CancelGrabPassive || transition === PointerDevice.CancelGrabExclusive) up(false)
            }
            function up(released: bool): void {
                if (!down) return
                down = false
                root.lifted(released)
            }
        }
    }
}
