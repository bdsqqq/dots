// Switch.qml
// Fluid Functionalism switch port with a Liquid Glass knob: white at rest;
// while pressed or travelling it swells ~1.55× into a clear lens that bends
// the on/off track beneath it, then settles on a spring. "for sliders and
// toggles, the knob transforms into Liquid Glass during interaction"
// (developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass#Controls);
// numbers from bilalgursen/liquid-glass Switch.tsx:34-55.
// why: binary system state should read as an on/off switch, not as a selected button.
//
// @prop ink - colours for track, thumb and label; a glass frame passes its
//   own (Frame.ink) so the switch stays legible on glass in both modes
// test hooks: beginPress(x), movePress(x, ms), endPress(ms) drive a drag
//   without a pointer (x in the switch's px).
// @prop known - `checked` is read, not a stand-in: the first reading is there
//   at once, later ones travel (primitives/Settled.qml)
// @prop target - what a toggle acts on, as text: if it changes during a
//   press, the release does nothing. optional.
// @prop holdEnabled - opt-in long press: 450ms without passing `holdSlop`
//   cancels the press (no toggle) and emits `held()`; off by default.
// @signal held()

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Logic

Item {
    id: root

    property bool checked: false
    property bool disabled: false
    property bool known: true
    property string label: ""
    property bool hovered: false
    property bool pressed: false
    property bool dragging: false
    property real pressStartX: 0
    property real pressOrigin: 0
    property var samples: []
    property var ink: Design.Theme.t.ink

    readonly property int trackWidth: 34
    readonly property int trackHeight: 20
    readonly property int thumbSize: 16
    readonly property int thumbOffset: 2
    readonly property int thumbTravel: trackWidth - thumbSize - thumbOffset * 2
    readonly property real lensScale: 1.55
    readonly property int dragDeadZone: 2
    // the knob layer's room past the track: the swollen knob + its shadow.
    readonly property int lensMargin: 12
    readonly property int minHitWidth: 44
    readonly property int minHitHeight: 44

    // position: 0 off .. 1 on, a spring (or the finger while dragging).
    property real position: 0
    property real positionVelocity: 0
    property real dragPosition: 0
    // glass: 0 white knob .. 1 lens, a spring toward pressed-or-travelling.
    property real glass: 0
    property real glassVelocity: 0
    readonly property real positionTarget: dragging ? dragPosition : (checked ? 1 : 0)
    readonly property bool travelling: Math.abs(position - positionTarget) > 0.03
    readonly property real glassTarget: (pressed || travelling) ? 1 : 0
    readonly property real knobScale: 1 + (lensScale - 1) * glass

    signal toggled(bool checked)
    signal held()
    property bool holdEnabled: false
    property string target: ""
    property string pressTarget: ""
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

    Primitives.Settled {
        id: settled
        item: root
        known: root.known
        onOnChanged: if (!on) root.settle()
    }
    // where it stands, without the travel.
    function settle() {
        if (pressed) return
        position = checked ? 1 : 0
        positionVelocity = 0
        glass = 0
        glassVelocity = 0
    }
    onCheckedChanged: if (!settled.on) settle()
    Component.onCompleted: settle()

    implicitWidth: trackWidth + (label.length > 0 ? labelText.implicitWidth + 10 : 0)
    implicitHeight: 32
    opacity: disabled ? 0.5 : 1

    function beginPress(x) {
        pressed = true
        pressTarget = target
        dragging = false
        pressStartX = x
        pressOrigin = checked ? 1 : 0
        dragPosition = pressOrigin
        samples = [{ t: Date.now(), x: x }]
    }

    function movePress(x, ms) {
        if (!pressed) return
        const t = ms === undefined ? Date.now() : ms
        // keep the flick window by age, plus the sample just before it, so a
        // fast input rate can't push the window's start out.
        const kept = samples.concat([{ t: t, x: x }])
        while (kept.length > 1 && kept[1].t <= t - Logic.flickWindowMs) kept.shift()
        samples = kept
        const delta = x - pressStartX
        if (!dragging && Math.abs(delta) < dragDeadZone) return
        dragging = true
        dragPosition = Math.max(0, Math.min(1, pressOrigin + delta / thumbTravel))
    }

    function endPress(ms) {
        if (!pressed) return
        const wasDragging = dragging
        // the window ends at release, so a move then a hold reads as still.
        const v = Logic.releaseVelocity(samples, ms === undefined ? Date.now() : ms, Logic.flickWindowMs)
        pressed = false
        // the spring picks up from where the finger left it.
        position = dragPosition
        dragging = false
        const next = wasDragging ? Logic.switchDecision(dragPosition, v) : !checked
        if (next !== checked && target === pressTarget) toggled(next)
    }

    function cancelPress() {
        pressed = false
        dragging = false
    }

    // both springs; runs only while something moves.
    FrameAnimation {
        running: root.glass !== root.glassTarget || root.position !== root.positionTarget
        onTriggered: {
            const dt = frameTime
            const pt = root.positionTarget
            if (root.dragging) {
                root.position = pt
                root.positionVelocity = 0
            } else {
                const p = Logic.springStep({ x: root.position, v: root.positionVelocity }, pt,
                                           Logic.switchSpring.omega, Logic.switchSpring.zeta, dt)
                const done = Logic.springSettled(p, pt, 0.002)
                root.position = done ? pt : p.x
                root.positionVelocity = done ? 0 : p.v
            }
            const gt = root.glassTarget
            const g = Logic.springStep({ x: root.glass, v: root.glassVelocity }, gt,
                                       Logic.switchSpring.omega, Logic.switchSpring.zeta, dt)
            const gd = Logic.springSettled(g, gt, 0.002)
            root.glass = gd ? gt : g.x
            root.glassVelocity = gd ? 0 : g.v
        }
    }

    RowLayout {
        anchors.centerIn: parent
        spacing: 10

        Item {
            id: trackSlot
            Layout.preferredWidth: root.trackWidth
            Layout.preferredHeight: root.trackHeight

            // the track and the knob's own layer, grown so the swollen lens
            // and its shadow aren't clipped; the label stays outside it.
            Item {
                id: knobLayer
                x: -root.lensMargin
                y: -root.lensMargin
                width: root.trackWidth + root.lensMargin * 2
                height: root.trackHeight + root.lensMargin * 2

                // offscreen only while the knob is glass; at rest
                // `restKnob` draws the same white disc without a layer.
                layer.enabled: root.glass > 0
                layer.smooth: true
                layer.effect: Primitives.KnobLens {
                    readonly property real d: root.thumbSize * root.knobScale
                    lensRect: Qt.rect(root.lensMargin + root.thumbOffset + root.thumbSize / 2 + root.position * root.thumbTravel,
                                      root.lensMargin + root.trackHeight / 2,
                                      d, d)
                    glass: root.glass
                }

                Rectangle {
                    id: track
                    x: root.lensMargin
                    y: root.lensMargin
                    width: root.trackWidth
                    height: root.trackHeight
                    radius: root.trackHeight / 2
                    readonly property color paint: root.checked
                        ? (root.hovered ? root.ink.preview : root.ink.fill)
                        : (root.hovered ? root.ink.hover : root.ink.well)
                    color: paint
                    border.width: root.checked ? 0 : 1
                    border.color: root.ink.line

                    Behavior on color {
                        enabled: settled.on
                        onEnabledChanged: if (!enabled) track.color = Qt.binding(() => track.paint)
                        ColorAnimation { duration: Design.Theme.t.durationFast }
                    }
                }
            }

            // the knob at glass 0, as knoblens.frag draws it: a white disc
            // over the track, no shadow.
            Rectangle {
                id: restKnob
                visible: !knobLayer.layer.enabled
                width: root.thumbSize * root.knobScale
                height: width
                x: root.thumbOffset + root.thumbSize / 2 + root.position * root.thumbTravel - width / 2
                y: root.trackHeight / 2 - height / 2
                radius: width / 2
                color: "white"
                antialiasing: true
            }
        }

        Primitives.T {
            id: labelText
            text: root.label
            visible: root.label.length > 0
            ink: root.ink
            tone: root.checked ? "fg" : "muted"
            Layout.alignment: Qt.AlignVCenter
        }
    }

    MouseArea {
        anchors.fill: parent
        // 44×44 without changing the switch's layout size: an unlabelled
        // 34×32 switch reaches 5px past each side and 6px above and below.
        // that fills a 44px header row exactly (the control center's slider
        // cards), so it never takes taps from the track beneath.
        anchors.leftMargin: -Math.max(0, (root.minHitWidth - root.width) / 2)
        anchors.rightMargin: anchors.leftMargin
        anchors.topMargin: -Math.max(0, (root.minHitHeight - root.height) / 2)
        anchors.bottomMargin: anchors.topMargin
        enabled: !root.disabled
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor

        onEntered: root.hovered = true
        onExited: root.hovered = false
        // the root's x: the hit area's own x is offset by its left margin.
        onPressed: function(mouse) { root.beginPress(mouse.x + anchors.leftMargin); root.armHold(mouse.x, mouse.y) }
        onPositionChanged: function(mouse) { root.trackHold(mouse.x, mouse.y); root.movePress(mouse.x + anchors.leftMargin) }
        onReleased: { holdTimer.stop(); root.endPress() }
        onCanceled: { holdTimer.stop(); root.cancelPress() }
    }
}
