// HoldArea.qml
// a MouseArea that is also held (../docs/CONTROLS.md, "hold any vertical"):
// 450ms stationary emits `held()` and the release doesn't click. moving past
// `holdSlop` cancels the hold for good and the press stays a click. the area
// that takes the click times the hold itself: a TapHandler under it never
// sees the press, one over it eats mouse clicks (Qt 6.12).
//
// @prop holdEnabled - false: a plain MouseArea, a long press still clicks
// @prop target - what a click acts on, compared as text; optional
// @readonly aimed - the target is still the one that was pressed: check it in
//   `onClicked`, or a change mid-press sends what the finger never saw
// @signal held()

import QtQuick
import "../primitives/FrameLogic.js" as Logic

MouseArea {
    id: root

    property bool holdEnabled: true
    readonly property int holdSlop: 6
    property real pressX: 0
    property real pressY: 0
    property bool strayed: false
    // disabled under the finger: nothing more comes of the press. qt runs the
    // hold timer on, and clicks.
    property bool dropped: false
    property string target: ""
    property string pressTarget: ""
    readonly property bool aimed: !dropped && target === pressTarget
    signal held()

    cursorShape: Qt.PointingHandCursor
    pressAndHoldInterval: Logic.holdMs
    onPressed: function(mouse) {
        pressX = mouse.x
        pressY = mouse.y
        strayed = false
        dropped = false
        pressTarget = target
    }
    onEnabledChanged: if (!enabled) dropped = true
    onPositionChanged: function(mouse) {
        if (pressed && !Logic.holdSurvives(mouse.x - pressX, mouse.y - pressY, holdSlop)) strayed = true
    }
    // left unaccepted, the release still clicks.
    onPressAndHold: function(mouse) {
        if (dropped) return
        if (holdEnabled && !strayed) held()
        else mouse.accepted = false
    }
}
