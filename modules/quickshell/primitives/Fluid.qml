// Fluid.qml
// one number that is either held by a finger or sprung to a target, and the
// only frame callback for motion. a retarget mid-flight keeps position and
// velocity, so any motion can be redirected (WWDC18 803,
// https://developer.apple.com/videos/play/wwdc2018/803/?time=426). the maths
// is fluid.ts and knob.ts springStep; see ../docs/FLUID.md.
//
// not Qt's SpringAnimation: a finger can't hold it or hand it a velocity.
//
// idle rule: the frame callback runs only while unsettled. held, the finger's
// events move it, so a still finger costs nothing. design/Motion.qml counts
// the active ones (`qs ipc call fluid active`).
//
// @prop position - unclamped: overshoots and rubber-bands. geometry reads it
// @prop progress - read-only, position clamped to 0..1. optics read it
// @prop velocity - units/s
// @prop target - read-only: where it's headed
// @prop tuning - { omega, zeta }, default Tokens fluidSurface
// @prop grain - this close to the target is there; set it where the unit isn't a
//   surface's whole way
// @prop holder, held - read-only: which gesture has it, or null; whether one has
// @prop settled - read-only: at the target and still
// @signal rested(at) - settled at `at`, or snapped there from elsewhere
// @fn to(target, how, thrown) - spring there; `how` overrides `tuning` for this
//   move, `thrown` the velocity it has, or the finger's as measured here.
//   whoever holds it loses it
// @fn grab(by, since, at), drag(by, position, raw), release(by, how, openFrom),
//   drop(by, target, how) - the gesture named `by` takes it where it is, taking
//   it from any other; moves it 1:1; and lets go, or gives up. the last three do
//   nothing unless `by` still holds it. release springs to fluid.ts
//   snapTarget (returned) with the finger's velocity; `how` applies only when
//   that is 1. `since` (ms) is when the finger landed, if it moved before the
//   grab; `at` is where the finger already has it, if it starts behind: it
//   catches up on Tokens fluidTrack instead of jumping, 1:1 on top of that. `raw` is where the finger's whole move would put it, if `position`
//   leaves some out (fluid.ts swipeDrag): velocity and target come from it
// @fn snap(value) - jump there with no velocity

import QtQuick
import "../design" as Design
import "FrameLogic.js" as Logic

Item {
    id: root

    property real position: 0
    property real velocity: 0
    property var tuning: Design.Theme.t.fluidSurface
    readonly property real progress: Math.min(Math.max(position, 0), 1)
    property real grain: 0.002
    readonly property alias target: core.target
    readonly property alias holder: core.holder
    readonly property bool held: core.holder !== null
    readonly property bool active: anim.running || held
    readonly property bool settled: !active

    signal rested(real at)

    function to(target: real, how: var, thrown: var): void {
        // taken from the finger (an IPC close mid-drag): keep its speed, not
        // the catching up's.
        if (thrown !== undefined) velocity = thrown
        else if (held) velocity = Logic.flick(core.samples, Date.now())
        core.holder = null
        core.lag = 0
        core.lagVelocity = 0
        core.target = target
        core.how = how ?? null
        anim.running = true
    }

    function grab(by: string, since: var, at: var): void {
        velocity = 0
        core.finger = at ?? position
        core.samples = [{ t: since ?? Date.now(), x: core.finger }]
        core.lag = core.finger - position
        core.lagVelocity = 0
        core.holder = by
        anim.running = core.lag !== 0
    }

    function drag(by: string, position: real, raw: var): void {
        if (core.holder !== by) return
        core.finger = position
        root.position = position - core.lag
        core.samples = Logic.trackSample(core.samples, { t: Date.now(), x: raw ?? position })
    }

    function release(by: string, how: var, openFrom: var): real {
        if (core.holder !== by) return core.target
        const next = Logic.snapTarget(core.samples[core.samples.length - 1].x, Logic.flick(core.samples, Date.now()), openFrom ?? 0.5)
        to(next, next === 1 ? how : null)
        return next
    }

    function drop(by: string, target: real, how: var): void {
        if (core.holder === by) to(target, how)
    }

    function snap(value: real): void {
        const there = !active && position === value
        anim.running = false
        core.holder = null
        core.lag = 0
        core.lagVelocity = 0
        core.target = value
        position = value
        velocity = 0
        if (!there) rested(value)
    }

    QtObject {
        id: core
        property real target: 0
        property var holder: null
        property var how: null
        property var samples: []
        // held: where the finger has it, and how far behind it still is.
        property real finger: 0
        property real lag: 0
        property real lagVelocity: 0
    }

    onActiveChanged: Design.Motion.active += active ? 1 : -1
    Component.onDestruction: if (active) Design.Motion.active -= 1

    FrameAnimation {
        id: anim
        running: false
        onTriggered: {
            if (root.held) {
                const t = Design.Theme.t.fluidTrack
                const lag = Logic.springStep({ x: core.lag, v: core.lagVelocity }, 0, t.omega, t.zeta, frameTime)
                const there = !Logic.springRests(t) || Logic.springSettled(lag, 0, root.grain)
                core.lag = there ? 0 : lag.x
                core.lagVelocity = there ? 0 : lag.v
                root.position = core.finger - core.lag
                if (there) running = false
                return
            }
            const k = core.how ?? root.tuning
            const s = Logic.springStep({ x: root.position, v: root.velocity }, core.target, k.omega, k.zeta, frameTime)
            if (!Logic.springRests(k) || Logic.springSettled(s, core.target, root.grain)) {
                root.position = core.target
                root.velocity = 0
                running = false
                root.rested(core.target)
            } else {
                root.position = s.x
                root.velocity = s.v
            }
        }
    }
}
