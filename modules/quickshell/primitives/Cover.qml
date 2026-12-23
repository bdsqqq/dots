// Cover.qml
// the input mask of a window that covers more of an output than it draws on:
// `item`, minus what others take there (../shell.qml claimsOver says who comes
// first). windows on one layer stack in the order they mapped, so a covering
// one leaves those out itself, wherever it ended up.
//
// @prop item - what the window takes otherwise; an empty one: nothing
// @prop holes - rects on the output (surfaces.ts Rect)
// @prop origin - the window's own top left on the output

import QtQuick
import Quickshell
import "FrameLogic.js" as Logic

Region {
    id: root

    property var holes: []
    property point origin: Qt.point(0, 0)

    // grown to the most holes seen, never shrunk (stack.ts regionPool).
    property int count: 0
    onHolesChanged: grow()
    Component.onCompleted: grow()
    function grow(): void {
        const next = Logic.regionPool(count, holes.length)
        for (let i = count; i < next; i++) regions.push(holeType.createObject(root, { slot: i }))
        count = next
    }
    readonly property Component holeType: Component {
        Region {
            required property int slot
            readonly property var r: root.holes[slot] ?? null
            x: r ? r.x - root.origin.x : 0
            y: r ? r.y - root.origin.y : 0
            width: r ? r.width : 0
            height: r ? r.height : 0
            intersection: Intersection.Subtract
        }
    }
}
