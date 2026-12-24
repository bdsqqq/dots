// SymbolLayer.qml
// one layer of a Symbol: a vector path that moves, scales, fades and draws on
// by itself, so a symbol can change the way SF Symbols do (bars light up one
// by one, a slash draws across, a speaker slides over).

import QtQuick
import QtQuick.Shapes
import "SymbolLogic.js" as Logic

Item {
    id: root

    /** a LayerPlan from SymbolLogic.plan(). */
    required property var placed
    property color color: "white"
    /** opacity from the hierarchy level or the variable value. */
    property real strength: 1
    /** 0..1 through a replace: grows and fades in, or draws on for slashes. */
    property real presence: 1
    /** 0..1 from the previous symbol's matching layer to this one's place. */
    property real slide: 1
    /** a change of `strength` eases; false: it is there at once. */
    property bool eases: true

    readonly property bool draws: Logic.drawsOn(placed.layer)
    readonly property real grow: draws ? 1 : 0.5 + 0.5 * presence

    /** `strength` as drawn. */
    property real shown: strength
    opacity: shown * (draws ? 1 : presence)

    // the volume bars ease between lit and unlit as the value moves. not
    // while sliding: that already moves the opacity frame by frame.
    Behavior on shown {
        enabled: root.eases && root.slide >= 1
        onEnabledChanged: if (!enabled) root.shown = Qt.binding(() => root.strength)
        NumberAnimation { duration: 160; easing.type: Easing.OutCubic }
    }

    transform: [
        Scale {
            origin.x: root.placed.cx
            origin.y: root.placed.cy
            xScale: root.grow
            yScale: root.grow
        },
        Translate {
            x: root.placed.from ? (root.placed.from.cx - root.placed.cx) * (1 - root.slide) : 0
            y: root.placed.from ? (root.placed.from.cy - root.placed.cy) * (1 - root.slide) : 0
        }
    ]

    // draw-on reveals the slash from its top-left end; the box includes the
    // path's control points, so it never cuts a finished layer.
    Item {
        id: reveal

        readonly property real pad: 2

        x: root.placed.box.x0 - pad
        y: root.placed.box.y0 - pad
        width: (root.placed.box.x1 - root.placed.box.x0 + 2 * pad) * (root.draws ? root.presence : 1)
        height: (root.placed.box.y1 - root.placed.box.y0 + 2 * pad) * (root.draws ? root.presence : 1)
        clip: root.draws

        Shape {
            x: root.placed.x - reveal.x
            y: root.placed.y - reveal.y
            // the curve renderer antialiases in the shader: sharp at any size, no msaa.
            preferredRendererType: Shape.CurveRenderer

            ShapePath {
                fillColor: root.color
                strokeColor: "transparent"
                strokeWidth: 0
                fillRule: ShapePath.WindingFill
                scale: Qt.size(root.placed.pathScale, root.placed.pathScale)

                PathSvg {
                    path: root.placed.layer.d
                }
            }
        }
    }
}
