// Accordion.qml
// Fluid Functionalism accordion port.
// why: a section that opens in place. the trigger is an ordinary row and the
//      chevron turning shows the state, so it sits flush with the rest of a card.
//
// @prop title - trigger label
// @prop detail - muted text after the title, or under it when `stacked`
// @prop symbol, symbolValue - optional leading SF Symbol (a pill's glyph)
// @prop known - symbol and symbolValue are read, not stand-ins (primitives/Settled.qml)
// @prop stacked - title over detail, like a control center pill (refs/12)
// @prop rowHeight - the trigger's height; 44 for touch targets
// @prop expanded - external open state
// @prop disabled - disables interaction
// @prop outer - metrics of the card it sits in; the trigger's highlight nests
//   in it at margin -rowBleed. rows inside take `outer` from the caller too:
//   the clip box in between doesn't change their radius
// @prop ink - colours for labels, chevron and highlight (the card's Frame.ink)
// @signal toggled(expanded) - emitted when trigger is clicked
// @prop holdEnabled - opt-in long press: 450ms stationary emits `held()`
//   instead of toggling; off by default.
// @signal held()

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
    property string symbol: ""
    property real symbolValue: -1
    property bool known: true
    property bool stacked: false
    property int rowHeight: Design.Theme.t.rowHeight

    Primitives.Settled { id: settled; item: root }

    signal toggled(bool expanded)
    signal held()
    property bool holdEnabled: false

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
        fill: root.ink.hover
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
        height: root.rowHeight
        spacing: Design.Theme.t.space2

        Symbols.Symbol {
            visible: root.symbol.length > 0
            name: root.symbol
            value: root.symbolValue
            known: root.known
            pointSize: 17
            color: root.ink.fg
            Layout.preferredWidth: 24
            Layout.preferredHeight: 24
            Layout.alignment: Qt.AlignVCenter
        }

        // side by side, or title over detail when stacked.
        GridLayout {
            columns: root.stacked ? 1 : 2
            rowSpacing: 0
            columnSpacing: Design.Theme.t.space2
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter

            Primitives.T {
                id: label
                text: root.title
                ink: root.ink
                size: root.stacked ? "headline" : "body"
                elide: Text.ElideRight
                Layout.fillWidth: true
            }

            Primitives.T {
                text: root.detail
                visible: root.detail.length > 0
                ink: root.ink
                size: "footnote"
                tone: "muted"
                elide: Text.ElideRight
                horizontalAlignment: root.stacked ? Text.AlignLeft : Text.AlignRight
                Layout.fillWidth: root.stacked
                Layout.maximumWidth: root.stacked ? Number.POSITIVE_INFINITY : Math.max(80, root.width * 0.5)
            }
        }

        Symbols.Symbol {
            id: chevron
            name: "chevron.right"
            pointSize: 11
            color: root.ink.muted
            readonly property real turn: root.expanded ? 90 : 0
            rotation: turn
            Layout.preferredWidth: Design.Theme.t.iconColumn
            Layout.preferredHeight: Design.Theme.t.iconColumn
            Layout.alignment: Qt.AlignVCenter

            Behavior on rotation {
                enabled: settled.on
                onEnabledChanged: if (!enabled) chevron.rotation = Qt.binding(() => chevron.turn)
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
        readonly property real room: root.expanded ? contentColumn.implicitHeight + Design.Theme.t.space1 : 0
        height: room
        clip: true

        Behavior on height {
            enabled: settled.on
            onEnabledChanged: if (!enabled) contentFrame.height = Qt.binding(() => contentFrame.room)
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

    HoldArea {
        anchors.fill: trigger
        enabled: !root.disabled
        hoverEnabled: true

        onEntered: root.hovered = true
        onExited: root.hovered = false
        onClicked: root.toggled(!root.expanded)
        holdEnabled: root.holdEnabled
        onHeld: root.held()
    }
}
