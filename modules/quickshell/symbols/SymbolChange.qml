// SymbolChange.qml
// a Symbol while it changes: each layer an item of its own, which slides,
// scales, fades and draws on by itself (SymbolLayer.qml). there only from the
// change until it is over; at rest Glyphs.still() draws the same pixels.
//
// @prop symbol - the Symbol
// @prop value - its value; starts as the one it showed, to ease from there

import QtQuick
import QtQuick.Effects
import "SymbolLogic.js" as Logic

Item {
    id: root

    required property Item symbol
    required property real value
    // layers on their way to a new strength.
    property int easing: 0
    // still being set up: nothing moves yet, but it isn't over.
    property bool held: true
    readonly property bool busy: held || easing > 0 || replace.running
    // the symbol can be on its way out with this in it.
    onBusyChanged: if (!busy) symbol?.rest()

    width: symbol.width
    height: symbol.height

    readonly property var layout: Logic.plan(symbol.current, symbol.previous, symbol.unit, width, height)
    readonly property var groups: Logic.drawGroups(layout.incoming)

    function restart() {
        replace.restart()
        held = false
    }

    NumberAnimation {
        id: replace
        target: root.symbol
        property: "elapsed"
        from: 0
        to: Logic.replaceSeconds
        duration: Logic.replaceSeconds * 1000
    }

    component Layer: SymbolLayer {
        id: layer
        width: root.width
        height: root.height
        color: root.symbol.color
        eases: root.symbol.eases
        readonly property bool easing: shown !== strength
        onEasingChanged: root.easing += easing ? 1 : -1
        Component.onDestruction: if (easing) root.easing--
    }

    Repeater {
        model: root.layout.outgoing

        Layer {
            required property var modelData
            placed: modelData
            strength: Logic.layerOpacity(modelData.layer, root.value)
            presence: Logic.outgoing(root.symbol.elapsed)
        }
    }

    // see Glyphs.cut.
    Repeater {
        model: root.groups

        Item {
            id: group

            required property var modelData

            anchors.fill: parent
            layer.enabled: modelData.cutters.length > 0
            layer.effect: MultiEffect {
                maskEnabled: true
                maskInverted: true
                maskSource: cutters
            }

            Repeater {
                model: group.modelData.painted

                Layer {
                    required property var modelData
                    placed: modelData
                    strength: Logic.placedOpacity(modelData, root.value, slide) * modelData.layer.opacity
                    presence: modelData.from ? 1 : Logic.incoming(root.symbol.elapsed)
                    slide: Logic.sliding(root.symbol.elapsed)
                }
            }

            Item {
                id: cutters
                anchors.fill: parent
                visible: false
                // the mask's texture: only where there is something to cut.
                layer.enabled: group.modelData.cutters.length > 0

                Repeater {
                    model: group.modelData.cutters

                    Layer {
                        required property var modelData
                        placed: modelData
                        color: "black"
                        presence: modelData.from ? 1 : Logic.incoming(root.symbol.elapsed)
                        slide: Logic.sliding(root.symbol.elapsed)
                    }
                }
            }
        }
    }
}
