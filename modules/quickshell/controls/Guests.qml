// Guests.qml
// the verticals a card hosts under its own rows (controlcenter/layout.ts
// `with`): each one's detail card without its back row's chevron, so its
// switch, rows, checks and wording are the same as in a card of its own.
//
// @prop registry - verticals/Registry.qml
// @prop ids - the hosted verticals, in order
// @prop ink, outer, holdKey, live - as DetailCard.qml's

import QtQuick
import QtQuick.Layouts
import "../design" as Design

ColumnLayout {
    id: root

    required property var registry
    property var ids: []
    property var ink: Design.Theme.t.glassInk
    property var outer: null
    property string holdKey: "detail"
    property bool live: true

    visible: ids.length > 0
    spacing: 0

    Repeater {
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
                holdKey: root.holdKey
                live: root.live
                ink: root.ink
                outer: root.outer
            }
            Item { Layout.preferredHeight: Design.Theme.t.space2 }
        }
    }
}
