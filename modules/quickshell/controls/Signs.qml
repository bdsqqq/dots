// Signs.qml
// the marks hosted verticals leave on the tile whose card holds them
// (verticals/vertical.ts `sign`): the sound tile's struck-out microphone. no
// room is kept for one that has nothing to say.
//
// @prop registry - verticals/Registry.qml
// @prop ids - the hosted verticals
// @prop ink - the tile's ink

import QtQuick
import "../design" as Design
import "../symbols" as Symbols

Row {
    id: root

    required property var registry
    property var ids: []
    property var ink: Design.Theme.t.glassInk

    readonly property var shown: ids.map(id => registry.sign(id)).filter(s => s !== null)

    visible: shown.length > 0
    spacing: Design.Theme.t.space2

    Repeater {
        model: root.shown.length
        Symbols.Symbol {
            required property int index
            readonly property var sign: root.shown[index] ?? null
            width: 16
            height: 16
            name: sign ? sign.symbol : ""
            pointSize: 12
            color: root.ink.fg
            Accessible.role: Accessible.StaticText
            Accessible.name: sign ? sign.label : ""
        }
    }
}
