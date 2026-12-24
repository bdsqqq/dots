// StatusIcon.qml
// one of the icons beside the bar's clock (verticals/bar.ts). one that comes or
// goes while the bar is up grows out of its place; with `animated` off, as the
// bar appears, all of it is simply as it is now.
//
// @prop icon - bar.ts StatusIcon, or null: not shown
// @prop space - px it takes, its gap included; 0: not shown
// @prop cell - px its symbol sits in the middle of, so one of another width moves nothing
// @prop textAt - where its text starts
// @prop texted - there is room for it
// @prop animated - its changes are seen
import QtQuick
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

Item {
    id: root

    property var icon: null
    property real space: 0
    property real cell: 0
    property real textAt: 0
    property bool texted: false
    property bool animated: false

    readonly property bool shown: icon !== null && space > 0
    // what it was, on its way out.
    property var last: null
    onIconChanged: if (icon) last = icon
    Component.onCompleted: if (icon) last = icon

    readonly property string symbol: (!texted && last?.bare ? last.bare : last?.symbol) ?? ""
    readonly property real symbolValue: last?.value ?? -1
    // a new Symbol starts as it is; one that is renamed morphs.
    onSymbolChanged: if (!animated || opacity === 0) {
        glyph.active = false
        glyph.active = true
    }

    implicitWidth: shown ? space : 0
    implicitHeight: Design.Theme.t.barHeight
    opacity: shown ? 1 : 0
    visible: opacity > 0
    Behavior on implicitWidth {
        enabled: root.animated
        NumberAnimation { duration: Design.Theme.t.durationMed; easing.type: Easing.OutCubic }
    }
    Behavior on opacity {
        enabled: root.animated
        NumberAnimation { duration: Design.Theme.t.durationMed }
    }

    Accessible.role: Accessible.StaticText
    Accessible.name: last?.label ?? ""
    Accessible.ignored: !shown

    Loader {
        id: glyph
        anchors.verticalCenter: parent.verticalCenter
        x: (root.cell - width) / 2
        sourceComponent: Symbols.Symbol {
            name: root.symbol
            value: root.symbolValue
            pointSize: 13
            color: Design.Theme.t.bezelForeground
        }
    }
    Primitives.T {
        visible: root.texted && text !== ""
        anchors.verticalCenter: parent.verticalCenter
        x: root.textAt
        text: root.last?.text ?? ""
        size: "footnote"
        numeric: true
        ink: Design.Theme.t.glassInk
    }
}
