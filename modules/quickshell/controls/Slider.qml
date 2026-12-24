// Slider.qml
// Fluid Functionalism compact slider port with normalized value API, and a
// Liquid Glass knob: a small white pill at rest that, on touch-down, springs
// into a clear lens ~1.8× wider and ~1.75× taller over the track, so the fill
// and ticks under it stay visible ("the transparent liquid lens can be seen
// through to precisely observe the value underneath it", WWDC25 219 @4:10).
// it stretches with drag velocity ("sliders preserve momentum and stretch",
// WWDC25 284 @18:07) and springs back to the pill on release.
// why: an 18px bordered track, hover preview, and a knob that gets out of the
//      way of the value while it's being set.
//
// @prop value - external source of truth, minimumValue..maximumValue
// @prop step - value increment for snapping while dragging
// @prop showTicks, tickValues - ticks; with ticks, a release near one snaps to it
// @prop minHitHeight - how tall it takes a press, past its own height
// @prop releaseValue - read-only: what letting go now would set
// @signal changeEnd(value) - emitted when interaction completes
// @prop known - `value` is read, not a stand-in: the knob is at the first
//   reading at once and travels to later ones (primitives/Settled.qml)
// @prop target - what a change acts on, as text: if it changes during a press,
//   the release emits nothing and the knob returns to `value`. optional.
// a press commits only as a tap or a horizontal drag: it locks to an axis
// after `axisSlop` px; horizontal then holds the gesture against the control
// center's Flickable, vertical (or a cancel, when the Flickable takes it)
// restores the pre-press value and emits nothing, so a scroll can't set it.
// test hooks: beginPress(x, y), movePress(x, ms, y), endPress(), cancelPress()
//   drive a drag without a pointer.
// @prop holdEnabled - opt-in long press: 450ms without passing `holdSlop`
//   cancels the press (no changeEnd) and emits `held()`; off by default.
// @signal held()

import QtQuick
import "../design" as Design
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Logic

Item {
    id: root

    property real value: 0.5
    property real minimumValue: 0
    property real maximumValue: 1
    property real step: 0.01
    property bool enabled: true
    property bool known: true
    property bool showTicks: true
    property var tickValues: [0.25, 0.5, 0.75]
    // colours; a glass frame passes its own (Frame.ink).
    property var ink: Design.Theme.t.ink

    signal changeEnd(real value)
    signal held()
    property bool holdEnabled: false
    readonly property int holdSlop: 6
    property real holdX: 0
    property real holdY: 0
    // runs only during a press: nothing ticks at rest.
    Timer {
        id: holdTimer
        interval: Logic.holdMs
        // the preview goes first, so the release finds no press to commit.
        onTriggered: { root.cancelPress(); root.held() }
    }
    function armHold(x, y) {
        holdX = x
        holdY = y
        if (holdEnabled) holdTimer.restart()
    }
    function trackHold(x, y) {
        if (holdTimer.running && !Logic.holdSurvives(x - holdX, y - holdY, holdSlop)) holdTimer.stop()
    }

    property real dragValue: clamp(value)
    property bool pendingExternalSync: false
    property bool hovered: false
    property bool pressed: false
    property real hoverValue: dragValue
    // the press's origin and locked axis ("none" | "x" | "y", knob.ts dragAxis).
    property real pressX: 0
    property real pressY: 0
    property string axis: "none"
    property string target: ""
    property string pressTarget: ""
    // under Flickable's drag threshold, so a horizontal drag locks first.
    readonly property int axisSlop: 6

    // the knob's usable travel is inset by half this on each side.
    readonly property int thumbSize: 24
    // rest pill; the lens is 1.8 × 1.75 of it (bilalgursen/liquid-glass
    // RangeSlider.tsx:50-52: 132×68 → 245×120).
    readonly property int knobRestWidth: 22
    readonly property int knobRestHeight: 16
    readonly property real knobLensWidth: knobRestWidth * 1.8
    readonly property real knobLensHeight: knobRestHeight * 1.75
    readonly property int trackHeight: 18
    readonly property int trackInset: 1
    // the knob layer's room past the slider: the lens's overhang + shadow.
    readonly property int lensMargin: 20
    property int minHitHeight: 44
    // a release within this share of the range of a tick (or an end) lands on it.
    readonly property real tickSnapShare: 0.03
    readonly property bool showingDragValue: pressed || pendingExternalSync
    readonly property real visualValue: showingDragValue ? dragValue : clamp(value)
    // what letting go now sets, unless the press is a vertical swipe.
    readonly property real releaseValue: showTicks
        ? Logic.snapToTicks(dragValue, tickValues.map(Number), minimumValue, maximumValue, tickSnapShare * (maximumValue - minimumValue))
        : dragValue
    readonly property real visualPercent: percentForValue(visualValue)
    readonly property real hoverPercent: percentForValue(hoverValue)
    readonly property real usableWidth: Math.max(0, width - thumbSize)
    readonly property real thumbX: visualPercent * usableWidth
    readonly property real thumbCenterX: thumbX + thumbSize / 2
    readonly property real hoverCenterX: hoverPercent * usableWidth + thumbSize / 2

    // knob motion: `glass` is a spring toward pressed (0 pill, 1 lens);
    // `velocity` is the pointer's px/s, decaying once it stops.
    property real glass: 0
    property real glassVelocity: 0
    property real velocity: 0
    property real lastMoveX: 0
    property real lastMoveMs: 0
    readonly property var stretch: Logic.stretch(velocity)
    readonly property real knobWidth: (knobRestWidth + (knobLensWidth - knobRestWidth) * glass) * stretch.x
    readonly property real knobHeight: (knobRestHeight + (knobLensHeight - knobRestHeight) * glass) * stretch.y
    Primitives.Settled { id: settled; item: root; known: root.known }
    // the drawn centre: follows the value, eased when not pressed. the share
    // eases, not the pixels: being laid out isn't a change.
    readonly property real knobCenterX: drawnPercent * usableWidth + thumbSize / 2
    property real drawnPercent: visualPercent
    Behavior on drawnPercent {
        enabled: settled.on && !root.pressed
        onEnabledChanged: if (!settled.on) root.drawnPercent = Qt.binding(() => root.visualPercent)
        NumberAnimation { duration: 140; easing.type: Easing.OutCubic }
    }

    implicitHeight: 36
    opacity: enabled ? 1 : 0.5

    function clamp(v) {
        return Math.max(minimumValue, Math.min(maximumValue, v))
    }

    function snap(v) {
        if (step <= 0) return clamp(v)
        return clamp(Math.round((v - minimumValue) / step) * step + minimumValue)
    }

    function percentForValue(v) {
        if (maximumValue === minimumValue) return 0
        return Math.max(0, Math.min(1, (v - minimumValue) / (maximumValue - minimumValue)))
    }

    function valueForX(localX) {
        const usable = Math.max(1, width - thumbSize)
        const thumbLeft = Math.max(0, Math.min(usable, localX - thumbSize / 2))
        return snap(minimumValue + (thumbLeft / usable) * (maximumValue - minimumValue))
    }

    function beginPress(x, y) {
        pendingExternalSync = false
        syncTimeout.stop()
        pressed = true
        pressX = x
        pressY = y === undefined ? 0 : y
        pressTarget = target
        axis = "none"
        velocity = 0
        lastMoveX = x
        lastMoveMs = Date.now()
        hoverValue = valueForX(x)
        dragValue = hoverValue
    }

    function movePress(x, ms, y) {
        if (!pressed) return
        axis = Logic.dragAxis(x - pressX, (y === undefined ? pressY : y) - pressY, axisSlop, axis)
        // a vertical swipe belongs to the Flickable: the knob goes back to `value`.
        if (axis === "y") {
            dragValue = clamp(value)
            velocity = 0
            return
        }
        const now = ms === undefined ? Date.now() : ms
        const dt = now - lastMoveMs
        if (dt > 0) velocity = (x - lastMoveX) / dt * 1000
        lastMoveX = x
        lastMoveMs = now
        hoverValue = valueForX(x)
        dragValue = hoverValue
    }

    function endPress() {
        finishPress(false)
    }

    function cancelPress() {
        finishPress(true)
    }

    function finishPress(canceled) {
        if (!pressed) return
        if (!Logic.sliderCommits(axis, canceled || target !== pressTarget)) {
            // no snap, no changeEnd: the knob springs back to `value`.
            pressed = false
            axis = "none"
            velocity = 0
            dragValue = clamp(value)
            return
        }
        dragValue = releaseValue
        pressed = false
        axis = "none"
        pendingExternalSync = true
        syncTimeout.restart()
        changeEnd(dragValue)
    }

    // what was let go of was for another one: not this one's value.
    onTargetChanged: if (pendingExternalSync) {
        pendingExternalSync = false
        syncTimeout.stop()
        dragValue = clamp(value)
    }

    onValueChanged: {
        if (pressed) return

        if (pendingExternalSync) {
            if (Math.abs(value - dragValue) <= Math.max(step * 2, 0.02)) {
                pendingExternalSync = false
                syncTimeout.stop()
            } else {
                return
            }
        }

        dragValue = clamp(value)
    }

    // the press spring and the stretch's decay. runs only while moving:
    // a settled, stationary press idles.
    FrameAnimation {
        running: root.glass !== (root.pressed ? 1 : 0) || root.glassVelocity !== 0 || root.velocity !== 0
        onTriggered: {
            const dt = frameTime
            const target = root.pressed ? 1 : 0
            const s = Logic.springStep({ x: root.glass, v: root.glassVelocity }, target,
                                       Logic.pressSpring.omega, Logic.pressSpring.zeta, dt)
            if (Logic.springSettled(s, target, 0.002)) {
                root.glass = target
                root.glassVelocity = 0
            } else {
                root.glass = s.x
                root.glassVelocity = s.v
            }
            // stretch eases out once the finger stops (no move events).
            const v = Logic.decay(root.velocity, dt, 0.08)
            root.velocity = Math.abs(v) < 20 ? 0 : v
        }
    }

    // the track and the knob's own layer: everything here is what the lens
    // refracts (fill, ticks, hover preview); text never is. sized past the
    // slider so the lens and its shadow aren't clipped.
    Item {
        id: knobLayer
        x: -root.lensMargin
        y: -root.lensMargin
        width: root.width + root.lensMargin * 2
        height: root.height + root.lensMargin * 2

        // offscreen only while the knob is glass: at rest the shader would
        // just draw the white pill over the track, which `restKnob` does
        // without a layer.
        layer.enabled: root.glass > 0
        layer.smooth: true
        layer.effect: Primitives.KnobLens {
            lensRect: Qt.rect(root.knobCenterX + root.lensMargin, root.height / 2 + root.lensMargin,
                              root.knobWidth, root.knobHeight)
            glass: root.glass
        }

        Rectangle {
            id: track
            x: root.lensMargin + root.trackInset
            y: root.lensMargin + Math.round((root.height - root.trackHeight) / 2)
            width: Math.max(0, root.width - root.trackInset * 2)
            height: root.trackHeight
            radius: height / 2
            color: "transparent"
            border.width: 1
            border.color: root.ink.line
            clip: true

            Rectangle {
                id: fill
                x: 0
                y: 0
                width: Math.max(0, Math.min(track.width, root.knobCenterX - root.trackInset))
                height: parent.height
                radius: parent.radius
                color: root.enabled ? root.ink.fill : root.ink.fillDisabled
            }

            Repeater {
                model: root.showTicks ? root.tickValues : []

                Rectangle {
                    id: tick
                    readonly property real tickValue: Number(modelData)
                    readonly property color paint: root.percentForValue(tickValue) <= root.visualPercent ? root.ink.onFill : root.ink.line
                    width: 3
                    height: 3
                    radius: 1.5
                    x: Math.max(0, Math.min(track.width - width, root.percentForValue(tickValue) * track.width - width / 2))
                    y: Math.round((track.height - height) / 2)
                    color: paint
                    opacity: root.percentForValue(tickValue) <= root.visualPercent ? 0.9 : 1

                    Behavior on color {
                        enabled: settled.on
                        onEnabledChanged: if (!enabled) tick.color = Qt.binding(() => tick.paint)
                        ColorAnimation { duration: Design.Theme.t.durationFast }
                    }
                }
            }

            Rectangle {
                id: hoverPreview
                visible: root.hovered && !root.pressed && root.enabled
                x: Math.max(0, Math.min(root.thumbCenterX, root.hoverCenterX) - root.trackInset)
                y: 0
                width: Math.abs(root.hoverCenterX - root.thumbCenterX)
                height: parent.height
                radius: parent.radius
                color: root.ink.preview
                opacity: visible ? 1 : 0

                Behavior on opacity {
                    NumberAnimation { duration: Design.Theme.t.durationMed; easing.type: Easing.OutQuad }
                }
            }
        }
    }

    // the knob at glass 0, as knoblens.frag draws it: a white pill over the
    // track, no shadow. stretch is 1 at rest (velocity decays to 0 first).
    Rectangle {
        id: restKnob
        visible: !knobLayer.layer.enabled
        width: root.knobWidth
        height: root.knobHeight
        x: root.knobCenterX - width / 2
        y: root.height / 2 - height / 2
        radius: Math.min(width, height) / 2
        color: "white"
        antialiasing: true
    }

    Timer {
        id: syncTimeout
        interval: 350
        repeat: false
        onTriggered: {
            root.pendingExternalSync = false
            root.dragValue = root.clamp(root.value)
        }
    }

    MouseArea {
        id: mouse
        anchors.fill: parent
        // at least 44px tall without changing the slider's layout height.
        anchors.topMargin: -Math.max(0, (root.minHitHeight - root.height) / 2)
        anchors.bottomMargin: anchors.topMargin
        // an item leaves out its far edge: turned round, that is the first
        // pixel of whatever is as wide around it.
        anchors.rightMargin: -1
        enabled: root.enabled
        hoverEnabled: true
        cursorShape: Qt.SizeHorCursor
        // once horizontal, the Flickable can't take the gesture.
        preventStealing: root.axis === "x"

        onEntered: root.hovered = true
        onExited: {
            root.hovered = false
            if (root.pressed && !pressed) root.endPress()
        }
        onPositionChanged: function(mouse) {
            root.trackHold(mouse.x, mouse.y)
            if (root.pressed) root.movePress(mouse.x, undefined, mouse.y)
            else root.hoverValue = root.valueForX(mouse.x)
        }
        onPressed: function(mouse) { root.beginPress(mouse.x, mouse.y); root.armHold(mouse.x, mouse.y) }
        onReleased: { holdTimer.stop(); root.endPress() }
        onCanceled: { holdTimer.stop(); root.cancelPress() }
    }
}
