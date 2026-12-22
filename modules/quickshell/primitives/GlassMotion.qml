// GlassMotion.qml
// glass materializing from nothing: a Fluid driven by a bool, 0 → 1 as it
// appears and back to 0 as it goes, for a Frame's or LiquidGlass's `progress`.
// the lens, highlights, rim, shadow and veil ramp with it, never window
// opacity (WWDC25 219 @2:55); see ../docs/MATERIAL.md, "materialize vs morph".
//
// ω = 22, ζ = 1: critically damped, no overshoot to clamp at the top.
//
// @prop shown - where it's headed: true → 1, false → 0
// @prop omega, zeta - the spring, default 22 / 1; an underdamped morph sets
//   its own (controlcenter/goo.ts gooSpring) and reads `position`
// @signal hidden - settled at 0 after `shown` went false; unload then
// the rest (progress, position, settled, snap) is Fluid's

import QtQuick

Fluid {
    id: root

    property bool shown: false
    property real omega: 22
    property real zeta: 1
    tuning: ({ omega: root.omega, zeta: root.zeta })

    signal hidden()

    onShownChanged: to(shown ? 1 : 0)
    onRested: (at) => { if (!shown && at <= 0) hidden() }
}
