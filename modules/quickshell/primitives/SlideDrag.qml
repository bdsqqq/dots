// SlideDrag.qml
// drags an open Slide back toward its bezel. it only recognises the drag and
// holds the grab, which also takes the touch from whatever was pressed under
// it: whether it counts, and from where, is the slide's `swipe`, which its
// window's Fingers feed.
//
// taken on its way in, the surface may be below closeFrom already: then only a
// move toward the bezel from there closes it.
//
// @prop slide - the Slide. a window with layers sets it as a finger lands, to the
//   one that finger moves until it lifts (../ControlCenter.qml `grip`)
// @prop upward - it leaves over the top edge; false: over the right one

import QtQuick
import "../design" as Design
import "FrameLogic.js" as Logic

DragHandler {
    id: root

    required property var slide
    property bool upward: false

    target: null
    xAxis.enabled: !upward
    yAxis.enabled: upward
    enabled: slide.usable

    // px along the slide, growing toward the bezel.
    function along(): real {
        return upward ? -centroid.scenePosition.y : centroid.scenePosition.x
    }
    // not once a close, or the strip, took it from the finger.
    readonly property bool dragging: slide.swipe.phase === "dragging" && slide.holder === "drag"

    // px across the slide, growing right or down.
    function beside(): real {
        return upward ? centroid.scenePosition.x : centroid.scenePosition.y
    }
    property real besideFrom: 0
    // px of finger that have it as far off home as it was found.
    property real strayFrom: 0
    property real swayFrom: 0
    onCentroidChanged: if (active) follow()
    onActiveChanged: {
        if (active) {
            if (slide.swipe.phase !== "pressed") return
            slide.swipe = Logic.swipeDrag(slide.swipe, along(), slide.position, dragThreshold)
            if (slide.swipe.phase !== "dragging") return
            slide.grab("drag", slide.swipe.t)
            besideFrom = beside()
            if (slide.breadth > 0) {
                strayFrom = Logic.unstretch(slide.stray.position, slide.size)
                swayFrom = Logic.unstretch(slide.sway.position, slide.breadth)
                slide.stray.grab("drag", slide.swipe.t)
                slide.sway.grab("drag", slide.swipe.t)
            }
            follow()
        } else {
            // a release reports its ungrab next, in this same event; what is
            // still held after it was not let go.
            Qt.callLater(root.abandon)
        }
    }
    onGrabChanged: (transition, point) => {
        // a second finger takes it from this handler, and may land after that in the
        // same event (Slide `shared`).
        if (transition === PointerDevice.CancelGrabExclusive) Qt.callLater(root.abandon)
        else if (transition === PointerDevice.UngrabExclusive) {
            if (point.state === EventPoint.Released) commit()
            else Qt.callLater(root.abandon)
        }
    }
    function follow(): void {
        if (!dragging) return
        const u = along()
        const shown = Logic.swipeShown(slide.swipe, u), raw = u - slide.swipe.x
        const at = (du) => Logic.dragPosition(slide.swipe.from, du, slide.travel, slide.size)
        if (!(slide.breadth > 0)) return slide.drag("drag", at(shown), at(raw))
        // drawn, only its stretch moves; the release goes by the finger.
        slide.drag("drag", slide.swipe.from, at(Math.abs(raw)))
        slide.stray.drag("drag", Logic.stretchOf(strayFrom + shown, slide.size))
        slide.sway.drag("drag", Logic.stretchOf(swayFrom + beside() - besideFrom, slide.breadth))
    }
    function commit(): void {
        if (!dragging) return
        // one caught on its way out goes on.
        const to = slide.release("drag", slide.back, slide.isOpen ? Math.min(slide.swipe.from, slide.closeFrom) : Infinity)
        slide.settleStray()
        if (to === 0 && slide.isOpen) slide.closeRequested()
    }
    function abandon(): void {
        if (!active && !slide.shared) slide.letBack()
    }
}
