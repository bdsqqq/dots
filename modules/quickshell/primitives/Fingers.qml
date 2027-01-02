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
// @signal landed(x, y, device, id) - a finger came down, at this scene point. `id` tells it
//   from the others that are down
// @signal moved(x, y, velocity, id) - one that is down moved there, at this velocity in px/s
// @signal lifted(released, point) - one went up, with its event point; false: cancelled
// @signal tapped(x, y) - one came down and went up in place, and no other did
//   meanwhile; after its lifted()
// @fn retire() - what they were at is over, as no lift may come: none counts as down any
//   more, reset() says so, and only one that lands after this is told of
// @fn untap() - the finger that is down no longer makes a tap

import QtQuick

Item {
    id: root

    property bool showing: false
    signal reset()
    signal landed(real x, real y, var device, int id)
    signal moved(real x, real y, vector2d velocity, int id)
    signal lifted(bool released, var point)
    signal tapped(real x, real y)

    property int fingers: 0
    // where the only finger landed; null once it moved or another joined it.
    property var spot: null
    function untap(): void { spot = null }
    property bool renewing: false
    function retire(): void {
        if (!fingers) return
        for (let i = 0; i < handlers.count; i++) if (handlers.objectAt(i)) handlers.objectAt(i).down = false
        // qt has a lost one down for good, and its handler with it: new ones take the
        // next press, and no finger that is down already.
        renewing = true
        renewing = false
    }
    function land(x: real, y: real, device: var, id: int): void {
        fingers++
        spot = fingers === 1 ? { x: x, y: y } : null
        landed(x, y, device, id)
    }
    function move(x: real, y: real, velocity: vector2d, id: int): void {
        if (spot && Math.max(Math.abs(x - spot.x), Math.abs(y - spot.y)) >= Application.styleHints.startDragDistance) spot = null
        moved(x, y, velocity, id)
    }
    function lift(point: var): void {
        const released = point?.state === EventPoint.Released
        fingers = Math.max(0, fingers - 1)
        const at = released && fingers === 0 ? spot : null
        spot = null
        lifted(released, point)
        if (at) tapped(at.x, at.y)
    }

    // the root's: a handler may be gone, with its window, by the time it runs.
    function sweep(): void {
        for (let i = 0; i < handlers.count; i++) {
            const finger = handlers.objectAt(i)
            if (finger && !finger.active) finger.up(null)
        }
    }

    Instantiator {
        id: handlers
        model: 10
        active: root.showing && !root.renewing
        onActiveChanged: {
            root.fingers = 0
            root.spot = null
            root.reset()
        }
        delegate: PointHandler {
            required property int index
            property bool down: false
            parent: root
            onActiveChanged: {
                if (active) {
                    down = true
                    root.land(point.scenePosition.x, point.scenePosition.y, point.device, index)
                }
                // a release reports its ungrab next, in this same event.
                else Qt.callLater(root.sweep)
            }
            onPointChanged: if (active && down) root.move(point.scenePosition.x, point.scenePosition.y, point.velocity, index)
            onGrabChanged: (transition, point) => {
                if (transition === PointerDevice.UngrabPassive || transition === PointerDevice.UngrabExclusive) up(point)
                else if (transition === PointerDevice.CancelGrabPassive || transition === PointerDevice.CancelGrabExclusive) up(null)
            }
            function up(eventPoint: var): void {
                if (!down) return
                down = false
                root.lift(eventPoint)
            }
        }
    }
}
