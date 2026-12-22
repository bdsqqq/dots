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
// @prop held, settled - read-only: under a finger; at the target and still
// @signal rested(at) - settled at `at`, or snapped there from elsewhere
// @fn to(target, how) - spring there; `how` overrides `tuning` for this move
// @fn grab(), drag(position), release(how) - a finger takes it where it is,
//   moves it 1:1, and lets go: it springs to fluid.ts snapTarget (returned)
//   with the finger's velocity; `how` applies only when that is 1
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
    readonly property alias target: state.target
    readonly property alias held: state.held
    readonly property bool active: anim.running || state.held
    readonly property bool settled: !active

    signal rested(real at)

    function to(target: real, how: var): void {
        // taken from the finger (an IPC close mid-drag): keep its speed.
        if (state.held) velocity = Logic.flick(state.samples, Date.now())
        state.held = false
        state.target = target
        state.how = how ?? null
        anim.running = true
    }

    function grab(): void {
        anim.running = false
        velocity = 0
        state.samples = [{ t: Date.now(), x: position }]
        state.held = true
    }

    function drag(position: real): void {
        if (!state.held) return
        root.position = position
        state.samples = Logic.trackSample(state.samples, { t: Date.now(), x: position })
    }

    function release(how: var): real {
        if (!state.held) return state.target
        const next = Logic.snapTarget(position, Logic.flick(state.samples, Date.now()))
        to(next, next === 1 ? how : null)
        return next
    }

    function snap(value: real): void {
        const there = !active && position === value
        anim.running = false
        state.held = false
        state.target = value
        position = value
        velocity = 0
        if (!there) rested(value)
    }

    QtObject {
        id: core
        property real target: 0
        property bool held: false
        property var how: null
        property var samples: []
    }

    onActiveChanged: Design.Motion.active += active ? 1 : -1
    Component.onDestruction: if (active) Design.Motion.active -= 1

    FrameAnimation {
        id: anim
        running: false
        onTriggered: {
            const k = state.how ?? root.tuning
            const s = Logic.springStep({ x: root.position, v: root.velocity }, state.target, k.omega, k.zeta, frameTime)
            if (Logic.springSettled(s, state.target, 0.002)) {
                root.position = state.target
                root.velocity = 0
                running = false
                root.rested(state.target)
            } else {
                root.position = s.x
                root.velocity = s.v
            }
        }
    }
}
