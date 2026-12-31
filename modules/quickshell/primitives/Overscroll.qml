// Overscroll.qml
// a list pulled past its end by a finger: what it shows stretches after it by the
// material's rule (material.ts), its viewport the rest size, and springs home. put
// one in a Flickable. only the drawing moves: contentY stays at the end, and its
// extent is what it was. a list that fits isn't `interactive`, so it doesn't give,
// as iOS's don't by default. a wheel, a touchpad and a mouse stop at the ends.
//
// qt has an overshoot of its own, but halves it again under a finger that catches it
// on its way back. so qt only says when a drag goes past an end, and takes the touch
// from what is under it; from there on the fingers move `offset`, as in Slide.qml.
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

    property bool touched: false
    // where each finger is, and how far each has gone since the last step.
    property var points: ({})
    property var steps: ({})
    // px of finger past the end by qt's count, at the last step.
    property real counted: 0
    // the first finger, where it landed, while it has scrolled nothing.
    property var fresh: null

    Fluid {
        id: pull
        tuning: Design.Theme.t.layerBack
        grain: 0.03
    }
    Translate { id: shift; y: pull.position }
    Component.onCompleted: target.contentItem.transform = shift
    Binding { target: root.target; property: "boundsMovement"; value: Flickable.StopAtBounds }
    Binding { target: root.target; property: "boundsBehavior"; value: root.thrown ? Flickable.DragAndOvershootBounds : Flickable.StopAtBounds }

    readonly property real start: target.originY - target.topMargin
    readonly property real end: Math.max(start, target.originY + target.contentHeight + target.bottomMargin - target.height)

    function step(): void {
        const by = Logic.sharedStep(Object.values(steps)).u
        steps = {}
        // qt has already halved it.
        const past = -2 * target.verticalOvershoot, more = past - counted
        counted = past
        if (!touched) return
        if (pull.position === 0) {
            if (past * more <= 0) return
            // qt leaves out all of the move that made it a drag. at an end already, only
            // the threshold is, as in SlideDrag.qml.
            const gone = fresh && fresh.at === target.contentY ? points[fresh.id] - fresh.y : 0
            fresh = null
            const slack = Math.max(0, Math.abs(gone) - Application.styleHints.startDragDistance)
            if (!pull.held) pull.grab("finger")
            pull.drag("finger", Logic.stretchOf(gone * past > 0 ? Math.sign(past) * Math.max(slack, Math.abs(more)) : more, height))
            return
        }
        if (by === 0 || !pull.held) return
        const was = Logic.unstretch(pull.position, height), now = was + by
        if (was * now > 0) return pull.drag("finger", Logic.stretchOf(now, height))
        // back at the end: the rest of it scrolls.
        pull.drag("finger", 0)
        target.contentY = Math.min(end, Math.max(start, target.contentY - now))
    }
    function letGo(): void {
        step()
        touched = false
        pull.drop("finger", 0)
        Qt.callLater(settle)
    }
    // qt would bring its own overshoot home unseen, and a finger landing meanwhile
    // would have that to undo first.
    function settle(): void {
        if (touched || target.flicking) return
        thrown = false
        if (target.verticalOvershoot !== 0) target.contentY = target.contentY
    }
    Connections {
        target: root.target
        function onVerticalOvershootChanged(): void { if (root.touched) Qt.callLater(root.step) }
        // stretched, a finger going back takes that up first.
        function onContentYChanged(): void {
            if (!pull.held || pull.position === 0) return
            const at = pull.position > 0 ? root.start : root.end
            if (root.target.contentY !== at) root.target.contentY = at
        }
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
            root.letGo()
            // no frame would bring it home.
            if (!root.Window.window?.visible) pull.snap(0)
        }
        onLanded: (x, y, device, id) => {
            root.step()
            if (fingers.fingers === 1) {
                root.touched = root.thrown = device?.type === PointerDevice.TouchScreen
                root.counted = -2 * root.target.verticalOvershoot
                root.fresh = { id: id, y: y, at: root.target.contentY }
            } else root.fresh = null
            root.points[id] = y
            if (root.touched && pull.position !== 0 && !pull.held) pull.grab("finger")
        }
        onMoved: (x, y, velocity, id) => {
            if (!root.touched) return
            root.steps[id] = { u: (root.steps[id]?.u ?? 0) + y - root.points[id], v: 0 }
            root.points[id] = y
            // fingers that move at once come one by one.
            Qt.callLater(root.step)
        }
        onLifted: if (fingers.fingers === 0) root.letGo(); else root.step()
    }
}
