// Overscroll.qml
// a list pulled past its end by a finger: what it shows stretches after it by the
// material's rule (material.ts), its viewport the rest size, and springs home. put
// one in a Flickable. only the drawing moves: contentY stays at the end, and its
// extent is what it was. a list that fits doesn't give, as iOS's don't by default.
// a wheel, a touchpad and a mouse stop at the ends.
//
// qt only says when a touch is a drag, taking it from what is under it, and flicks
// what one finger let go. in between the fingers move one number, `scroll` less the
// travel `offset` stands for, so an end is nowhere special. qt's own count can't be
// part of it: that is one finger's, halved past an end, and kept from the last touch.
//
// @prop target - the Flickable. what it draws outside itself follows `offset` too
// @prop offset - read-only: px its content is drawn below where it is scrolled to

import QtQuick
import QtQuick.Window
import "../design" as Design
import "FrameLogic.js" as Logic

Item {
    id: root

    required property Flickable target
    readonly property alias offset: pull.position

    parent: target
    width: target.width
    height: target.height

    readonly property real start: target.originY - target.topMargin
    readonly property real end: Math.max(start, target.originY + target.contentHeight + target.bottomMargin - target.height)

    // a finger is down that may drag it, and the fingers have it.
    property bool touched: false
    property bool owned: false
    // more than one finger had a part in it: qt knows the speed of the first only.
    property bool shared: false
    // while owned, where it is scrolled to, and where that was, for its speed.
    property real scroll: 0
    property var samples: []
    // where each finger is, and how far each has gone since the last step.
    property var points: ({})
    property var steps: ({})
    // the only finger, where it landed, until it drags.
    property var fresh: null
    // px of travel not drawn yet: more than the finger's own last step.
    property real owed: 0
    // where all that was before the moves in `steps`.
    property var base: null
    // the end it is out at: 1 the start, -1 the end.
    property int side: 1

    Fluid {
        id: pull
        tuning: Design.Theme.t.layerBack
        grain: 0.03
        // home: what its spring runs past that is the other end's side.
        onPositionChanged: if (!held && position * root.side < 0) snap(0)
    }
    Translate { id: shift; y: pull.position }
    Component.onCompleted: target.contentItem.transform = shift
    Binding { target: root.target; property: "boundsMovement"; value: Flickable.StopAtBounds }
    Binding { target: root.target; property: "boundsBehavior"; value: root.thrown ? Flickable.DragAndOvershootBounds : Flickable.StopAtBounds }

    function own(): void {
        if (!touched || owned) return
        owned = true
        scroll = target.contentY
        samples = []
    }
    // fingers that move at once come one by one: each time all of it is worked out
    // again from where it began. not later: qt has them just before it draws a frame,
    // and has moved the list its own way.
    function step(): void {
        let by = Logic.sharedStep(Object.values(steps)).u
        if (!owned) return
        if (by === 0) return put()
        if (!base) {
            base = { scroll: scroll, drawn: pull.position, owed: owed, fresh: fresh }
            Qt.callLater(stepped)
        }
        let late = by * base.owed > 0 ? base.owed : 0
        // qt takes some moves to call it a drag, and leaves them out. at an end already
        // only the threshold is, as in SlideDrag.qml: the next moves bring the rest.
        if (base.fresh) {
            const gone = points[base.fresh.id] - base.fresh.y, way = Math.sign(gone)
            const slack = Math.abs(base.scroll - (way > 0 ? start : end)) < 0.01 ? Math.max(0, Math.abs(gone) - Application.styleHints.startDragDistance) : 0
            by = way * Math.min(Math.abs(by), slack)
            late = way * slack - by
            fresh = null
        }
        const raw = base.scroll - Logic.unstretch(base.drawn, height) - by - late
        scroll = Math.min(end, Math.max(start, raw))
        const travel = scroll - raw
        let drawn = Logic.stretchOf(travel, height)
        owed = 0
        if (late !== 0 && Math.abs(drawn) > Math.abs(base.drawn + by)) {
            drawn = base.drawn + by
            owed = travel - Logic.unstretch(drawn, height)
        }
        if (travel !== 0) {
            side = Math.sign(travel)
            if (!pull.held) pull.grab("finger")
        }
        pull.drag("finger", drawn)
        put()
    }
    function stepped(): void {
        steps = {}
        base = null
        if (owned) samples = Logic.trackSample(samples, { t: Date.now(), x: -scroll })
    }
    // qt's own drag may have it elsewhere, or past an end unseen.
    function put(): void {
        if (owned && (Math.abs(target.contentY - scroll) > 0.01 || target.verticalOvershoot !== 0)) target.contentY = scroll
    }
    // what qt moved is put back by the end of the touch that did it. the rest is its
    // owner's, as rows come and go: the fingers go on from there.
    function follow(): void {
        if (!owned || Math.abs(target.contentY - scroll) <= 0.01) return
        stepped()
        scroll = target.contentY
        samples = []
    }
    // `released`: not cancelled, so it may flick.
    function letGo(released: bool): void {
        // qt has just flicked it from where it had it.
        const speed = !released ? 0 : shared ? Logic.flick(samples, Date.now()) : target.flicking ? -target.verticalVelocity : 0
        const had = owned
        if (had) {
            target.cancelFlick()
            put()
        }
        stepped()
        touched = owned = false
        owed = 0
        fresh = null
        if (had) {
            const out = pull.position !== 0
            // thrown back into the list it scrolls on, and what is left of the stretch
            // goes home meanwhile: with no speed of its own, or it would go twice as fast.
            const on = (!out || speed * side < 0) && flick(speed)
            if (!on) target.returnToBounds()
            if (!out) pull.snap(0)
            else if (on) pull.to(0, null, 0)
            else pull.drop("finger", 0)
            // at an end already, it doesn't arrive there.
            if (!out && target.contentY <= start) arrived(-1)
            if (!out && target.contentY >= end) arrived(1)
        }
        Qt.callLater(settle)
    }
    // px/s, a finger's way. false: too slow to go a pixel.
    function flick(speed: real): bool {
        if (speed * speed < 2 * target.flickDeceleration) return false
        thrown = true
        target.flick(0, speed)
        return true
    }
    // qt would bring its own overshoot home unseen.
    function settle(): void {
        if (touched || target.flicking) return
        thrown = false
        if (target.verticalOvershoot !== 0) target.contentY = target.contentY
    }
    Connections {
        target: root.target
        function onDraggingVerticallyChanged(): void { if (root.target.draggingVertically) root.own() }
        function onContentYChanged(): void { if (root.owned) Qt.callLater(root.follow) }
        function onFlickEnded(): void { Qt.callLater(root.settle) }
        function onAtYBeginningChanged(): void { if (root.target.atYBeginning) root.arrived(-1) }
        function onAtYEndChanged(): void { if (root.target.atYEnd) root.arrived(1) }
    }
    // a finger's flick brings its speed along: qt's own would brake to stop at the end,
    // so it is let past it, unseen, and ends there.
    property bool thrown: false
    function arrived(way: int): void {
        const speed = target.verticalVelocity
        if (!thrown || !target.flicking || pull.held || !(speed * way > 0)) return
        side = -way
        pull.to(0, null, -speed)
        Qt.callLater(() => { if (!root.touched) root.target.cancelFlick() })
    }

    // over the list, not in it: moving, a Flickable keeps touches from what it holds.
    Fingers {
        id: fingers
        parent: root.target.parent
        x: root.target.x
        y: root.target.y
        z: root.target.z + 1
        width: root.width
        height: root.height
        showing: root.target.interactive && root.target.enabled && (root.Window.window?.visible ?? false)
        onReset: {
            root.letGo(false)
            // no frame would bring it home.
            if (!root.Window.window?.visible) pull.snap(0)
        }
        onLanded: (x, y, device, id) => {
            root.stepped()
            root.shared = fingers.fingers > 1
            if (!root.shared) {
                root.touched = root.thrown = device?.type === PointerDevice.TouchScreen && root.end - root.start > 0.5
                root.fresh = { id: id, y: y }
            } else root.fresh = null
            root.points[id] = y
            // caught on its way home.
            if (root.touched && !root.owned && pull.active) {
                root.fresh = null
                root.own()
                pull.grab("finger")
            }
        }
        onMoved: (x, y, velocity, id) => {
            if (!root.touched) return
            root.steps[id] = { u: (root.steps[id]?.u ?? 0) + y - root.points[id], v: 0 }
            root.points[id] = y
            if (root.owned) root.step(); else Qt.callLater(root.stepped)
        }
        onLifted: released => {
            if (fingers.fingers === 0) return root.letGo(released)
            root.stepped()
            // the first one's lift is a release to qt.
            if (!root.owned) return
            root.target.cancelFlick()
            root.put()
        }
    }
}
