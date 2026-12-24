// Guests.qml
// the verticals a card hosts under its own rows (controlcenter/layout.ts
// `with`): each one's detail card without its back row's chevron, so its
// switch, rows, checks and wording are the same as in a card of its own.
//
// @prop registry - verticals/Registry.qml
// @prop ids - the hosted verticals, in order
// @prop ink, outer, live - as DetailCard.qml's
// @prop newHoldKey - a function: a DetailCard's `holdKey`, another each time
// @prop wanted - { id } asked for, a new object each time: if hosted, the list
//   around this scrolls until it's in view, and keeps it there as rows above
//   it come in, until a finger scrolls; if not, it's the host: to the top

import QtQuick
import QtQuick.Layouts
import "../design" as Design

ColumnLayout {
    id: root

    required property var registry
    property var ids: []
    property var ink: Design.Theme.t.glassInk
    property var outer: null
    required property var newHoldKey
    property bool live: true
    property var wanted: null
    // not a binding: its own change handler could still read the last one's.
    function wantedIndex(): int { return wanted ? ids.indexOf(wanted.id) : -1 }

    // the Flickable around it, once it's in one.
    property Flickable list: null
    property bool following: false
    property bool rewind: false
    function follow(): void {
        following = wantedIndex() >= 0
        Qt.callLater(show)
    }
    function show(): void {
        for (let p = parent; p && !list; p = p.parent) if (p instanceof Flickable) list = p
        if (rewind) {
            rewind = false
            // not one that makes way for another tile's.
            if (list && live) {
                list.cancelFlick()
                list.contentY = 0
            }
        }
        const guest = following ? cards.itemAt(wantedIndex()) : null
        if (!guest || !list || !(list.height > 0)) return
        const top = guest.mapToItem(list.contentItem, 0, 0).y
        // all of it, or its top where it's taller than the list.
        const y = Math.min(top, Math.max(list.contentY, top + guest.height - list.height))
        list.contentY = Math.max(0, Math.min(y, list.contentHeight - list.height))
    }
    onWantedChanged: { rewind = wanted !== null && wantedIndex() < 0; follow() }
    onIdsChanged: follow()
    Component.onCompleted: follow()
    onYChanged: Qt.callLater(show)
    onHeightChanged: Qt.callLater(show)
    Connections {
        target: root.list
        function onMovementStarted() { root.following = false }
        function onContentHeightChanged() { Qt.callLater(root.show) }
        function onHeightChanged() { Qt.callLater(root.show) }
    }

    visible: ids.length > 0
    spacing: 0

    Repeater {
        id: cards
        model: root.ids
        ColumnLayout {
            id: guest
            required property string modelData
            Layout.fillWidth: true
            spacing: 0
            Rectangle {
                Layout.fillWidth: true
                Layout.bottomMargin: Design.Theme.t.space1
                Layout.preferredHeight: 1
                color: root.ink.line
            }
            DetailCard {
                Layout.fillWidth: true
                hosted: true
                registry: root.registry
                vertical: guest.modelData
                holdKey: root.newHoldKey()
                live: root.live
                ink: root.ink
                outer: root.outer
            }
            Item { Layout.preferredHeight: Design.Theme.t.space2 }
        }
    }
}
