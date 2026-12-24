// Slide.qml
// a surface that slides in from a screen edge: a Fluid (0 out past the bezel,
// 1 home) plus when its window maps, and who moves it: the shell's `isOpen`,
// a finger pulling it in from the edge ("strip", EdgePull.qml) or one dragging
// it back ("drag", SlideDrag.qml). every way in and out is this one spring.
//
// mapped from the open until the exit has played out. nothing is drawn before
// `revealed`; the surface waits at 0, then springs, or catches up with the
// finger. it moves whole: content and glass read `position` and nothing fades,
// as a fade that runs out before the motion reads as a flash.
//
// @prop isOpen - the shell's
// @prop revealed - the surface can be drawn (GlassBackdrop `revealed`)
// @prop travel - px it moves between 0 and 1
// @prop lead - px of that hidden past its visible edge (a shadow), so the visible
//   edge is what sits under a pulling finger
// @prop underFinger - a pull that finds it on its way out brings it under the
//   finger, instead of moving it on from where it is
// @prop openFrom - a pull let go opens from this position, projected
// @prop closeFrom - a drag back closes from under this one
// @prop mapped - read-only: the window's visibility
// @prop usable - read-only: takes input and focus: not under a pulling finger,
//   nor while nothing is drawn
// @prop pull - read-only: the edge finger's primitives/edge.ts EdgePull, or
//   null: held, or let go (`thrown`) before the reveal and waiting for it
// @prop swipe - read-only: the fingers on the surface's own window (fluid.ts Swipe)
// @signal opening() - about to show, from closed
// @signal unmapped() - the exit has played and the window left
// @signal closeRequested() - dragged back
// @fn pullTo(pull, by) - the edge finger has the surface at `pull.at`. may come
//   before the shell opens it. `by`: the EdgePull it is, whose pull this is
//   from here on
// @fn pullEnd(pull, open, by) - it let go; not drawn yet, the surface leaves with
//   its velocity once it is. `open` false: nothing comes of it, or of one
//   still waiting to be drawn. to close, the shell drops isOpen first. does
//   nothing to a pull that isn't `by`'s
// @fn landed(u), lifted(), cleared() - the window's fingers (Fingers.qml); u is
//   px along the slide, growing toward the bezel
// @fn yieldSwipe() - that finger is somebody else's until it lifts: it drags
//   nothing here, and what it dragged comes back
// @fn forceUnmap() - unmap a closing surface now (the shell's settle watchdog)

import QtQuick
import "../design" as Design
import "FrameLogic.js" as Logic

Fluid {
    id: root

    property bool isOpen: false
    property bool revealed: true
    property real travel: 1
    property real lead: 0
    property bool underFinger: false
    property real openFrom: 0.5
    property real closeFrom: 0.5
    property bool mapped: false
    property var pull: null
    property var puller: null
    property var swipe: Logic.noSwipe
    readonly property bool usable: isOpen && pull === null && revealed

    signal opening()
    signal unmapped()
    signal closeRequested()

    function pullTo(next: var, by: var): void {
        puller = by
        pull = next
        materialize()
    }
    function pullEnd(last: var, open: bool, by: var): void {
        if (pull === null || puller !== by) return
        pull = open ? last : null
        // still open though this finger didn't open it (`bar show` mid-pull).
        materialize()
    }
    function landed(u: real): void {
        swipe = Logic.swipeDown(swipe, u, Date.now())
        // a second finger off the surface leaves the drag its grab.
        if (swipe.phase === "cancelled") yieldSwipe()
    }
    function yieldSwipe(): void {
        swipe = Logic.swipeCancel(swipe)
        drop("drag", 1, Design.Theme.t.fluidRelease)
    }
    function lifted(): void { swipe = Logic.swipeUp(swipe) }
    function cleared(): void { swipe = Logic.noSwipe }
    function forceUnmap(): void {
        if (!mapped || isOpen) return
        snap(0)
        if (mapped) unmap()
    }
    function unmap(): void {
        mapped = false
        unmapped()
    }

    onIsOpenChanged: {
        // the speed is the finger's own: the surface may still be catching up.
        const thrown = pull !== null && holder === "strip" ? Logic.edgeVelocity(pull, Date.now()) : undefined
        if (isOpen) {
            // reopened mid-exit it turns around as it was.
            if (!mapped) {
                mapped = true
                opening()
            }
            materialize()
            return
        }
        pull = null
        // a finger still down doesn't carry over into a reopening.
        swipe = Logic.swipeCancel(swipe)
        if (revealed) {
            to(0, null, thrown)
        } else {
            // never revealed: nothing to play out. snap(0) from rest at 0
            // emits no rested(), so unmap here (or the capture stays on).
            snap(0)
            if (mapped) unmap()
        }
    }
    onRevealedChanged: materialize()
    onRested: (at) => { if (at <= 0 && !isOpen && mapped) unmap() }

    function materialize(): void {
        if (!isOpen || !revealed) return
        if (pull === null) {
            to(1)
            return
        }
        if (pull.thrown === null) {
            if (holder !== "strip") grab("strip", pull.swipe.t, pull.at)
            drag("strip", pull.at)
            return
        }
        // out past the bezel there is nothing to throw back.
        const thrown = holder === "strip" ? pull.thrown : Math.max(0, pull.thrown)
        pull = null
        to(1, Design.Theme.t.fluidRelease, thrown)
    }
}
