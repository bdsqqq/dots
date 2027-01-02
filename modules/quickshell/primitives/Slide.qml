// Slide.qml
// a surface that slides in from a screen edge: a Fluid (0 out past the bezel,
// 1 home) plus when its window maps, and who moves it: the shell's `isOpen`,
// a finger pulling it in from the edge ("strip", EdgePull.qml) or one dragging
// it back ("drag", SlideDrag.qml).
//
// mapped from the open until the exit has played out. nothing is drawn before
// `revealed`; the surface waits at 0, then springs, or catches up with the
// finger. under a finger it moves whole and nothing fades.
//
// with `near` 0 every way in and out is that one spring. with `near` set, an
// open or close no finger carries stays by the final place instead: `position`
// is only ever where a finger put it, and `there`, a second Fluid, is how much
// of the surface has arrived. offset, scale, opacity and blur of such a move all
// read `there` (Tokens.qml "layers"), so none can run out before another, and
// each reads both fluids at all times, so no hand-over between them can jump.
//
// @prop isOpen - the shell's
// @prop revealed - the surface can be drawn (GlassBackdrop `revealed`)
// @prop travel - px it moves between 0 and 1
// @prop lead - px of that hidden past its visible edge (a shadow), so the visible
//   edge is what sits under a pulling finger
// @prop blank - px of `travel` that bring in only its shadow or the gap around it
//   (`lead`, if nobody says)
// @prop underFinger - a pull that finds it on its way out brings it under the
//   finger, instead of moving it on from where it is
// @prop openFrom - a pull let go opens from this position, projected
// @prop closeFrom - a drag back closes from under this one
// @prop near - px short of home an open without a finger starts from; 0: it
//   travels the whole way
// @prop keyed - a key or IPC asked for the next change of `isOpen`: from rest it
//   happens at once. one in flight turns around on its spring instead
// @prop back - the tuning a finger's release brings it home with
// @prop size - px it is long at rest along the slide: past home it stretches as
//   something that long (material.ts)
// @prop breadth - px it is across the slide, if a drag stretches it off home any way
//   and `position` stays where it was taken. 0: it goes along the slide with the
//   finger. either way `travel` px of finger are the whole way out for the release
// @prop there - read-only: the Fluid above, 1 where `near` is 0
// @prop stray, sway - read-only: the Fluids it is off home by with `breadth`, px:
//   along the slide, growing toward the bezel as `landed` does; and across it,
//   growing right or down
// @prop offset - read-only: px out from home, toward the bezel
// @prop still - read-only: none of its fluids moves or is held
// @prop mapped - read-only: the window's visibility
// @prop usable - read-only: takes input and focus: not under a pulling finger,
//   nor while nothing is drawn, or none of it has arrived yet
// @prop hidden - read-only: a finger has dragged all there is to see of it past the
//   bezel, and no 12px of it are back since. its lift can get lost, so it may stay there
// @prop takes - read-only: usable and not hidden, so its window may have touch and keys
// @prop pull - read-only: the edge finger's primitives/edge.ts EdgePull, or
//   null: held, or let go (`thrown`) before the reveal and waiting for it
// @prop swipe - read-only: the fingers on the surface's own window (fluid.ts Swipe)
// @signal opening() - about to show, from closed
// @signal unmapped() - the exit has played and the window left
// @signal closeRequested() - dragged back
// @signal lost() - while `hidden`, a pull took it or it was closed: no finger on its
//   window has it any more
// @fn pullTo(pull, by) - the edge finger has the surface at `pull.at`. may come
//   before the shell opens it. `by`: the EdgePull it is, whose pull this is
//   from here on
// @fn pullEnd(pull, open, by) - it let go; not drawn yet, the surface leaves with
//   its velocity once it is. `open` false: nothing comes of it, or of one
//   still waiting to be drawn. to close, the shell drops isOpen first. does
//   nothing to a pull that isn't `by`'s
// @prop shared - read-only: several fingers have it, stretched. those that move pull
//   by their mean, the others hold, and the last one's lift takes it home: whose
//   the release would be nobody can say, so it closes nothing
// @fn landed(u, v, id), moved(u, v, id), lifted(), cleared() - the window's fingers
//   (Fingers.qml); u is px along the slide, growing toward the bezel, v across it.
//   without an id a second finger ends a drag, stretched or not.
//   cleared, a drag is over without a lift, and gives up
// @fn yieldSwipe() - that finger is somebody else's until it lifts: it drags
//   nothing here, and what it dragged comes back
// @fn arrive() - be home now, without a move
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
    property real blank: lead
    property bool underFinger: false
    property real openFrom: 0.5
    property real closeFrom: 0.5
    property real near: 0
    property bool keyed: false
    property var back: Design.Theme.t.fluidRelease
    property real size: 0
    property real breadth: 0
    readonly property alias there: presence
    readonly property alias stray: lean
    readonly property alias sway: across
    readonly property real offset: (1 - position) * travel + (1 - there.position) * away
    readonly property bool still: settled && there.settled && stray.settled && sway.settled
    // px `there` covers. a throw goes further, so it leaves as fast as the finger.
    property real away: near
    // mapped and not yet placed: nothing of it has been drawn.
    property bool fresh: false
    property bool mapped: false
    property var pull: null
    property var puller: null
    property var swipe: Logic.noSwipe
    readonly property bool shared: swipe.phase === "cancelled" && holder === "drag"
    // where each finger is, and how far each has gone since the surface last moved.
    property var points: ({})
    property var steps: ({})
    readonly property bool usable: isOpen && pull === null && revealed && there.position > 0
    property bool hidden: false
    // px of it on screen. a finger can rest right at 0: without the 12 every pixel it
    // trembles would give the keyboard away and take it back. and one that lets go of it
    // out there is about to close it.
    readonly property real shows: travel - blank - offset
    onShowsChanged: see()
    onHolderChanged: see()
    function see(): void {
        if (shows >= Logic.edgeSlop) hidden = false
        else if (shows <= 0 && holder === "drag") hidden = true
    }
    readonly property bool takes: usable && !hidden

    signal opening()
    signal unmapped()
    signal closeRequested()
    signal lost()

    function pullTo(next: var, by: var): void {
        puller = by
        pull = next
        if (hidden && holder === "drag") lost()
        materialize()
    }
    function pullEnd(last: var, open: bool, by: var): void {
        if (pull === null || puller !== by) return
        pull = open ? last : null
        // still open though this finger didn't open it (`bar show` mid-pull).
        materialize()
    }
    function landed(u: real, v: var, id: var): void {
        step()
        points[id] = { u: u, v: v }
        const joins = shared || id !== undefined && holder === "drag" && (breadth > 0 || position > 1)
        swipe = Logic.swipeDown(swipe, u, Date.now())
        // a second finger off the surface leaves the drag its grab.
        if (swipe.phase === "cancelled" && !joins) yieldSwipe()
    }
    function moved(u: real, v: real, id: int): void {
        const was = points[id]
        points[id] = { u: u, v: v }
        if (!shared || !was) return
        steps[id] = { u: (steps[id]?.u ?? 0) + u - was.u, v: (steps[id]?.v ?? 0) + v - was.v }
        // fingers that move at once come one by one.
        Qt.callLater(step)
    }
    // from what is drawn: nothing to hand over from one finger to another.
    function step(): void {
        const by = Logic.sharedStep(Object.values(steps))
        steps = {}
        if (!shared || by.u === 0 && by.v === 0) return
        if (!(breadth > 0)) return drag("drag", Logic.dragPosition(position, by.u, travel, size))
        stray.drag("drag", Logic.stretchOf(Logic.unstretch(stray.position, size) + by.u, size))
        sway.drag("drag", Logic.stretchOf(Logic.unstretch(sway.position, breadth) + by.v, breadth))
    }
    function yieldSwipe(): void {
        swipe = Logic.swipeCancel(swipe)
        letBack()
    }
    // a drag gives up: home, or on out if it was leaving.
    function letBack(): void {
        const home = isOpen ? 1 : 0
        // with `breadth` it stood still, whatever the finger's speed.
        if (breadth > 0 && holder === "drag") to(home, back, 0)
        else drop("drag", home, back)
        settleStray()
    }
    function settleStray(): void {
        stray.drop("drag", 0, back)
        sway.drop("drag", 0, back)
    }
    function arrive(): void {
        fresh = false
        stray.snap(0)
        sway.snap(0)
        there.snap(1)
        snap(1)
    }
    function lifted(): void {
        step()
        swipe = Logic.swipeUp(swipe)
        if (shared && swipe.fingers === 0) letBack()
    }
    function cleared(): void {
        const left = holder === "drag"
        swipe = Logic.noSwipe
        if (left) letBack()
    }
    function forceUnmap(): void {
        if (!mapped || isOpen) return
        snap(0)
        if (mapped) unmap()
    }
    function unmap(): void {
        mapped = false
        hidden = false
        if (near > 0) {
            snap(0)
            there.snap(0)
        }
        stray.snap(0)
        sway.snap(0)
        unmapped()
    }
    // leave from right here, with the speed it has. `there` decays by
    // exp(-omega t), so over `away` px it starts at away * omega px/s.
    function leave(thrown: var): void {
        const rest = still
        to(position, null, thrown)
        const out = -velocity * travel
        if (position > 0) snap(position)
        const k = Design.Theme.t.layerExit
        if (keyed && rest) there.snap(0)
        else if (there.settled && there.position === 1) {
            away = Math.min(Math.max(near, out / k.omega), Design.Theme.t.layerThrow)
            there.to(0, k, -k.omega)
        }
        else there.to(0, k)
    }

    onIsOpenChanged: {
        // the speed is the finger's own: the surface may still be catching up.
        const thrown = pull !== null && holder === "strip" ? Logic.edgeVelocity(pull, Date.now()) : undefined
        if (isOpen) {
            // reopened mid-exit it turns around as it was.
            if (!mapped) {
                fresh = near > 0
                mapped = true
                opening()
            }
            materialize()
            return
        }
        pull = null
        if (hidden && holder === "drag") lost()
        // a finger still down doesn't carry over into a reopening.
        swipe = Logic.swipeCancel(swipe)
        settleStray()
        if (revealed && near > 0) {
            leave(thrown)
        } else if (revealed) {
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
    Fluid {
        id: presence
        position: root.near > 0 ? 0 : 1
        tuning: Design.Theme.t.layerEnter
        onRested: (at) => { if (at <= 0 && !root.isOpen && root.mapped) root.unmap() }
    }
    Fluid { id: lean; grain: 0.03 }
    Fluid { id: across; grain: 0.03 }

    function materialize(): void {
        if (!isOpen || !revealed) return
        // mapping may reveal it at once: this has run already, inside that.
        if (near > 0 && !fresh && pull === null && still && position === 1 && there.position === 1) return
        const first = fresh
        fresh = false
        if (pull === null) {
            if (first) {
                away = near
                snap(1)
                // ease-out: at its fastest as it starts.
                if (keyed) there.snap(1)
                else there.to(1, null, there.tuning.omega)
                return
            }
            if (near > 0) there.to(1)
            to(1, near > 0 ? Design.Theme.t.layerEnter : null)
            return
        }
        // a finger brings all of it: what is caught on its way out clears up.
        if (first) there.snap(1)
        else if (near > 0 && there.target !== 1) there.to(1, Design.Theme.t.fluidTrack)
        if (pull.thrown === null) {
            if (holder !== "strip") grab("strip", pull.swipe.t, pull.at)
            drag("strip", pull.at)
            return
        }
        // out past the bezel there is nothing to throw back.
        const thrown = holder === "strip" ? pull.thrown : Math.max(0, pull.thrown)
        // let go before it could be drawn: it shows where the finger left it.
        if (first) position = Math.min(Math.max(pull.at, 0), 1)
        pull = null
        to(1, back, thrown)
    }
}
