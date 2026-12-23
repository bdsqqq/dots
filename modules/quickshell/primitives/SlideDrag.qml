// SlideDrag.qml
// drags an open Slide back toward its bezel. it only recognises the drag and
// holds the grab, which also takes the touch from whatever was pressed under
// it: whether it counts, and from where, is the slide's `swipe`, which its
// window's Fingers feed.
//
// taken on its way in, the surface may be below closeFrom already: then only a
// move toward the bezel from there closes it.
//
// @prop slide - the Slide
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

    onCentroidChanged: if (active) follow()
    onActiveChanged: {
        if (active) {
            if (slide.swipe.phase !== "pressed") return
            slide.swipe = Logic.swipeDrag(slide.swipe, along(), slide.position, dragThreshold)
            if (slide.swipe.phase !== "dragging") return
            slide.grab("drag", slide.swipe.t)
            follow()
        } else {
            // a release reports its ungrab next, in this same event; what is
            // still held after it was not let go.
            Qt.callLater(root.abandon)
        }
    }
    onGrabChanged: (transition, point) => {
        if (transition === PointerDevice.CancelGrabExclusive) abandon()
        else if (transition === PointerDevice.UngrabExclusive) {
            if (point.state === EventPoint.Released) commit()
            else abandon()
        }
    }
    function follow(): void {
        if (!dragging) return
        const u = along()
        const at = (du) => Logic.dragPosition(slide.swipe.from, du, slide.travel)
        slide.drag("drag", at(Logic.swipeShown(slide.swipe, u)), at(u - slide.swipe.x))
    }
    function commit(): void {
        if (dragging && slide.release("drag", Design.Theme.t.fluidRelease, Math.min(slide.swipe.from, slide.closeFrom)) === 0) slide.closeRequested()
    }
    function abandon(): void {
        if (!active) slide.drop("drag", 1, Design.Theme.t.fluidRelease)
    }
}
