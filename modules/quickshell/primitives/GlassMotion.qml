// GlassMotion.qml
// glass materializing from nothing: one spring, 0 → 1 as it appears and
// back to 0 as it goes, for a Frame's or LiquidGlass's `progress`. the lens,
// highlights, rim, shadow and veil ramp with it, never window opacity (WWDC25
// 219 @2:55); see ../docs/MATERIAL.md, "materialize vs morph".
//
// knob.ts's springStep at ω = 22, ζ = 1 (critically damped: no overshoot to
// clamp at the top). retargeting keeps the current velocity, so a retrigger
// mid-close turns around smoothly. `progress` is clamped to 0..1.
//
// @prop shown - where it's headed: true → 1, false → 0
// @prop omega, zeta - the spring, default 22 / 1; an underdamped morph sets
//   its own and reads `position`, which overshoots
// @prop progress - read-only, 0..1
// @prop settled - read-only: at its target and still
// @signal hidden - settled at 0 after `shown` went false; unload then
// @fn snap(value) - jump to `value` with no velocity (the black fallback)

import QtQuick
import "FrameLogic.js" as Logic

Item {
    id: root

    property bool shown: false
    readonly property real progress: Math.min(Math.max(position, 0), 1)
    readonly property bool settled: !anim.running
    // the materialize spring; a morph overrides both (controlcenter/goo.ts gooSpring)
    property real omega: 22
    property real zeta: 1

    property real position: 0
    property real velocity: 0

    signal hidden()

    function snap(value: real): void {
        // already at rest at zero: hidden() has fired for this close.
        const wasHidden = !anim.running && position <= 0 && velocity === 0
        position = value
        velocity = 0
        anim.running = false
        if (!shown && value <= 0 && !wasHidden) hidden()
    }

    onShownChanged: anim.running = true

    FrameAnimation {
        id: anim
        running: false
        onTriggered: {
            const target = root.shown ? 1 : 0
            const s = Logic.springStep({ x: root.position, v: root.velocity }, target, root.omega, root.zeta, frameTime)
            if (Logic.springSettled(s, target, 0.002)) {
                root.position = target
                root.velocity = 0
                running = false
                if (!root.shown) root.hidden()
            } else {
                root.position = s.x
                root.velocity = s.v
            }
        }
    }
}
