// GlyphButton.qml
// one of a vertical's glyph buttons (vertical.ts `actions`: media's previous,
// play, next), 44px, the same in a tile (controlcenter/Slot.qml) and in a
// detail card's header (DetailCard.qml). dimmed while it can't be used.
//
// a click counts only if the action is still the one that was pressed: a
// player that takes over under the finger isn't what was tapped. it takes the
// tap even when it can't run it, so nothing under it does.
//
// @prop act - verticals/registry.ts SlotAction, or null
// @prop holdEnabled - a long press is `held` instead of a click
// @signal called(action) - { op, input } to run
// @signal held()

import QtQuick
import "../design" as Design
import "../symbols" as Symbols

Item {
    id: root

    property var act: null
    property var ink: Design.Theme.t.glassInk
    property alias holdEnabled: area.holdEnabled
    readonly property bool usable: act !== null && act.enabled && !act.busy

    signal called(var action)
    signal held()

    function run(): void { if (usable) called(act.action) }

    implicitWidth: 44
    implicitHeight: 44
    opacity: usable ? 1 : 0.4
    Accessible.role: Accessible.Button
    Accessible.name: act !== null ? act.label : ""
    Accessible.onPressAction: run()

    Rectangle {
        anchors.centerIn: parent
        width: 40; height: 40; radius: 20
        color: area.pressed && root.usable ? root.ink.pressed : area.containsMouse ? root.ink.hover : "transparent"
    }
    Symbols.Symbol {
        anchors.centerIn: parent
        width: 24; height: 24
        name: root.act !== null ? root.act.symbol : ""
        pointSize: 17
        color: root.ink.fg
    }
    HoldArea {
        id: area
        anchors.fill: parent
        hoverEnabled: root.usable
        cursorShape: root.usable ? Qt.PointingHandCursor : Qt.ArrowCursor
        target: JSON.stringify([root.usable, root.act])
        onClicked: if (aimed) root.run()
        onHeld: root.held()
    }
}
