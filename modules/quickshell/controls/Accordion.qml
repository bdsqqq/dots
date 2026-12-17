// Accordion.qml
// Fluid Functionalism accordion port.
// why: a section that opens in place. the trigger is an ordinary row and the
//      chevron turning shows the state, so it sits flush with the rest of a card.
//
// @prop title - trigger label
// @prop expanded - external open state
// @prop disabled - disables interaction
// @prop outer - metrics of the card it sits in; the trigger's highlight nests
//   in it at margin -rowBleed. rows inside take `outer` from the caller too:
//   the clip box in between doesn't change their radius
// @prop ink - colours for labels, chevron and highlight (the card's Frame.ink)
// @signal toggled(expanded) - emitted when trigger is clicked

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

Item {
    id: root

    default property alias contentData: contentColumn.data

    property string title: ""
    property string detail: ""
    property bool expanded: false
    property bool disabled: false
    property bool hovered: false
    property var outer: null
    property var ink: Design.Theme.t.ink
    // the set for the part of a vibrant glass face under this control
    // (Frame.inkAt); content inside narrows it again.
    readonly property var localInk: ink && ink.frame ? ink.frame.inkAt(root) : ink

    signal toggled(bool expanded)

    implicitWidth: Math.max(trigger.implicitWidth, contentFrame.implicitWidth)
    implicitHeight: trigger.height + contentFrame.height
    opacity: disabled ? 0.5 : 1

    // the trigger is a row like any other: same height, same text edge as the
    // card's header, highlight bleeding rowBleed past it. open sections get no
    // extra panel; the chevron turning says it.
    Primitives.Frame {
        id: hoverBackground
        x: margin
        y: 0
        width: root.width - margin * 2
        height: trigger.height
        role: "field"
        outer: root.outer
        margin: -Design.Theme.t.rowBleed
        material: "highlight"
        fill: root.localInk.hover
        opacity: root.hovered && !root.disabled ? 1 : 0

        Behavior on opacity {
            NumberAnimation { duration: Design.Theme.t.durationFast; easing.type: Easing.OutQuad }
        }
    }

    RowLayout {
        id: trigger
        x: 0
        y: 0
        width: root.width
        height: Design.Theme.t.rowHeight
        spacing: Design.Theme.t.space2

        Primitives.T {
            id: label
            text: root.title
            ink: root.localInk
            elide: Text.ElideRight
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
        }

        Primitives.T {
            text: root.detail
            visible: root.detail.length > 0
            ink: root.localInk
            size: "footnote"
            tone: "muted"
            elide: Text.ElideRight
            horizontalAlignment: Text.AlignRight
            Layout.maximumWidth: Math.max(80, root.width * 0.5)
            Layout.alignment: Qt.AlignVCenter
        }

        Symbols.Symbol {
            id: chevron
            name: "chevron.right"
            pointSize: 11
            color: (root.localInk.frame ? root.localInk.frame.inkAt(chevron) : root.localInk).muted
            rotation: root.expanded ? 90 : 0
            Layout.preferredWidth: Design.Theme.t.iconColumn
            Layout.preferredHeight: Design.Theme.t.iconColumn
            Layout.alignment: Qt.AlignVCenter

            Behavior on rotation {
                NumberAnimation { duration: Design.Theme.t.durationMed; easing.type: Easing.OutCubic }
            }
        }
    }

    // the clip box is rowBleed wider on each side so row highlights inside
    // aren't cut off; the column itself sits on the text edge.
    Item {
        id: contentFrame
        x: -Design.Theme.t.rowBleed
        y: trigger.height
        width: root.width + Design.Theme.t.rowBleed * 2
        height: root.expanded ? contentColumn.implicitHeight + Design.Theme.t.space1 : 0
        clip: true

        Behavior on height {
            NumberAnimation { duration: Design.Theme.t.durationMed; easing.type: Easing.OutCubic }
        }

        // rows inside share the trigger's edge; their highlights bleed like it.
        ColumnLayout {
            id: contentColumn
            x: Design.Theme.t.rowBleed
            y: 0
            width: root.width
            spacing: 0
        }
    }

    MouseArea {
        anchors.fill: trigger
        enabled: !root.disabled
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor

        onEntered: root.hovered = true
        onExited: root.hovered = false
        onClicked: root.toggled(!root.expanded)
    }
}
