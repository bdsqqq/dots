// EdgePull.qml
// one edge zone's finger: tells a pull into the screen from the rest, moves a
// Slide with it, and says when lisgd's report of that same finger is due. the
// window it lands on feeds it (Fingers.qml): an edge strip (../EdgeStrips.qml),
// the bar while it covers the top strips (../Bar.qml), or an open surface that
// covers its own strip and only watches. the maths is edge.ts.
//
// it only opens: a pull on a surface that is already open moves nothing, unless a
// finger left it out of sight (Slide `hidden`).
//
// @prop zone, by - what the log calls the zone and the window it landed on
// @prop owner - what it opens: primitives/surfaces.ts Owner, or "bar"
// @prop top - the top edge, pulled down; false: the right one, pulled left
// @prop bezel - the scene x (y) the surface comes out from under
// @prop reach - only fingers that land this close to `bezel` count; 0: all
// @prop from, to - and only those that land between these, px along the edge in
//   the scene. a finger beside them still ends a pull, as any second one does
// @prop showing - the window is mapped
// @prop surface - the Slide it moves, or null
// @prop opened - it is open or asked for
// @prop previewAllowed - a launcher preview won't displace another owner
// @prop pulling - read-only: a finger is dragging the surface in, including a preview
// @prop following - read-only: a finger that pulled is still down, also on an
//   open surface, or after a second finger or another surface ended the pull
// @signal requested(open) - ask the shell for the surface, or give it back
// @signal finished(to) - the pull is over: open | closed | cancelled | taken
// @signal ended() - that finger lifted, or the window went away under it
// @fn landed(x, y, bare), moved(x, y, velocity), lifted(released, point), reset() - Fingers.qml's;
//   bare is false over a bar button, where a long press is still a click
// @fn take() - the surface isn't wanted any more: the finger lets go, and a pull
//   let go before the surface was drawn is forgotten
// @fn cancel(kept) - the window it landed on takes no input any more: nothing
//   comes of the finger here, nor, when `kept`, of lisgd's report of it

import QtQml
import "FrameLogic.js" as Logic

QtObject {
    id: root

    required property string zone
    property string by: "strip"
    property bool observed: false
    property string owner: ""
    property bool top: false
    property real bezel: 0
    property real reach: 0
    property real from: -Infinity
    property real to: Infinity
    property bool showing: true
    property var surface: null
    property bool opened: false
    property bool previewAllowed: true
    // a preview keeps the swipe pressed: only the usual axis lock can throw it
    // open or claim a later lisgd report. the timer never supplies a move.
    readonly property bool pressed: pull.swipe.phase === "pressed" && pull.swipe.fingers === 1
    readonly property bool eligible: zone === "top" && owner === "launcher" && pressed && previewAllowed && !opened && (showing || observed) && !!surface
    onEligibleChanged: if (!eligible) candidate = false
    property bool candidate: false
    onCandidateChanged: if (candidate) hold.restart(); else hold.stop()
    property bool preview: false
    readonly property bool pulling: (preview && pressed) || (pull.swipe.phase === "dragging" && pull.swipe.fingers > 0)
    readonly property Timer hold: Timer {
        interval: Logic.edgeHoldMs
        onTriggered: root.peek()
    }
    function peek(): void {
        if (!candidate || !eligible) return
        candidate = false
        preview = true
        follow(true)
    }
    property bool following: false
    // the one followed pulled on an open surface.
    property bool idle: false
    // primitives/edge.ts EdgePull.
    property var pull: Logic.noPull
    // the Slide it last pulled: `surface` may be another output's by the end.
    property var pulled: null
    // its event, from the pull on, and when that finger landed.
    property var run: null
    property double landedAt: 0

    signal requested(bool open)
    signal finished(string to)
    signal ended()

    Component.onDestruction: reset()
    // a throw it still waits to draw must not come out on a later opening.
    onShowingChanged: {
        if (showing || observed) return
        reset()
        letGo(false)
    }

    // the popups moved to another output under the finger; the old surface
    // closes by itself.
    onSurfaceChanged: {
        candidate = false
        if (pulled === surface) return
        if (!pulling) {
            letGo(false)
            return
        }
        pull = Logic.edgeCancel(pull)
        finish("cancelled")
    }
    function letGo(open: bool): void { if (pulled) pulled.pullEnd(pull, open, root) }

    // an inward turn starts at the elbow, not the physical bezel. use the
    // same strip-local origin for the move and the release timestamp check.
    property var elbow: null
    function turnFrom(x: real, y: real, at: double): void {
        elbow = x
        idle = false
        pull = Logic.edgeDown(Logic.noPull, 0, y, at)
    }
    function out(x: real, y: real): real { return top ? bezel - y : x - (elbow ?? bezel) }
    function side(x: real, y: real): real { return top ? x : y }

    // unmapped or its output gone (the panel turned off) under a finger: no
    // release will come.
    function reset(): void {
        while (pull.swipe.fingers > 0) lifted(false)
    }
    function landed(x: real, y: real, bare = true, now = Date.now()): void {
        const was = pulling
        if (!pull.swipe.fingers) {
            elbow = null
            landedAt = now
        }
        preview = false
        pull = reach > 0 ? Logic.edgeDownWithin(pull, out(x, y), side(x, y), now, reach) : Logic.edgeDown(pull, out(x, y), side(x, y), now)
        if (side(x, y) < from || side(x, y) > to) pull = Logic.edgeCancel(pull)
        if (was) finish("cancelled")
        candidate = bare && eligible
    }
    function moved(x: real, y: real, velocity = null, now = Date.now()): void {
        if (pull.swipe.fingers === 0 || (!surface && !opened)) return
        const began = !pulling
        // wl_touch.up has no position. its velocity can point back to (0, 0).
        const speed = velocity ? (top ? velocity.y : -velocity.x) : undefined
        const along = velocity ? side(velocity.x, velocity.y) : undefined
        pull = Logic.edgeMove(pull, out(x, y), side(x, y), now, elbow === null && surface && surface.mapped && !surface.underFinger ? surface.position : 0, surface ? surface.travel : 1, speed, along, surface?.size)
        // leave an upward start to the bar's close drag. sideways drift gets
        // the full axis slop before edgeMove cancels the hold.
        if (candidate && by === "bar" && pull.dx >= Logic.launcherSlop) hold.stop()
        if (!pulling) {
            if (!began) finish("cancelled")
            else if (candidate && Logic.edgeAxis(pull.dx, pull.dy, Logic.launcherSlop) === "pull") peek()
            return
        }
        follow(began)
    }
    function follow(began: bool): void {
        if (!pressed) following = true
        if (began && opened && !surface?.hidden) {
            pull = Logic.edgeCancel(pull)
            idle = true
            tell()
            return
        }
        const asks = began && !opened
        pulled = surface
        surface.pullTo(preview ? Logic.launcherPreview(pull, surface.travel) : pull, root)
        if (asks) requested(true)
        if (began) tell()
    }
    function tell(): void {
        // the strips have more to do after this, whatever becomes of the event.
        try {
            run?.drop()
            run = Logic.beginEvent("edge.pull", "interactive", { zone: zone, trigger: by }, Date.now() - landedAt)
        } catch (e) { console.warn("edge pull: no event: " + e) }
    }
    function lifted(released: bool, point = null, now = Date.now()): void {
        if (pull.swipe.fingers === 0) return
        const was = pulling
        // wl_touch.up carries no position: the last move can be the previous
        // scene point, or the current one when Qt repeats it at release.
        const atLastMove = pos => out(pos.x, pos.y) - pull.swipe.x === pull.dx
        const timed = point && (atLastMove(point.sceneLastPosition) || atLastMove(point.scenePosition))
        const launcherTravel = owner === "launcher" ? surface?.travel : undefined
        pull = Logic.edgeUp(released ? pull : Logic.edgeCancel(pull), now, timed ? point : null, launcherTravel)
        const opens = was && surface !== null && Logic.edgeOpens(pull, now, surface.openFrom)
        if (was) finish(opens ? "open" : "closed")
        if (!following || pull.swipe.fingers > 0) return
        following = false
        const rested = idle
        idle = false
        ended()
        if (rested) log("already")
    }
    function take(): void {
        candidate = false
        if (pulling) {
            pull = Logic.edgeCancel(pull)
            finish("taken")
        }
        else letGo(false)
    }
    // `handed`: the same finger goes on as another gesture, which tells of it.
    function cancel(kept: bool, handed = false): void {
        if (pull.swipe.fingers === 0) return
        const was = pulling
        pull = Logic.edgeCancel(pull)
        if (kept) following = true
        const told = run
        if (handed) run = null
        if (was) finish("cancelled")
        if (handed) try { told?.drop() } catch (e) { console.warn("edge pull: no event: " + e) }
    }
    function finish(to: string): void {
        // closed before the pull ends, or the surface would take input between.
        if (to === "closed" || to === "cancelled") requested(false)
        letGo(to === "open")
        finished(to)
        log(to)
    }
    function log(to: string): void {
        // travel: toward the middle of the screen. drift: along the edge.
        const told = run
        run = null
        try {
            told?.finish(to === "open" ? "succeeded" : "skipped", Object.assign({ toState: to, reasonCode: to === "open" ? "" : to },
                observed ? {} : { progress: Math.max(0, pull.at), travelPx: Math.abs(pull.dx), driftPx: Math.abs(pull.dy) }))
        } catch (e) { console.warn("edge pull: no event: " + e) }
    }
}
