// Symbol.qml
// an SF Symbol drawn from Apple's own vector layers: hierarchical opacity,
// variable value (volume bars), slash cutouts, and SF Symbols-style replace
// when `name` changes (shared shapes slide, the rest shrink and fade, slashes
// draw on). see SymbolLogic.js (parse.ts) for the data and timing.
//
// the SVGs come from the private private-assets repo (extract.swift, nix
// links them to $XDG_DATA_HOME/sf-symbols). a missing one draws nothing and
// warns once.
//
// @prop name - SF Symbol name, one of names.ts
// @prop pointSize - like a font's: 13 draws the template's own size
// @prop symbolScale - "small" | "medium" | "large", apple's optical scales
// @prop value - 0..1 lights variable layers up to it; -1 shows no value
// @prop keyline - a dark colour draws a tight keyline behind the symbol
//   (primitives/Keyline.qml), for light symbols on clear glass; unset by
//   default, no extra pass

import QtQuick
import QtQuick.Effects
import Quickshell
import Quickshell.Io
import "../primitives" as Primitives
import "SymbolLogic.js" as Logic

Item {
    id: root

    property string name: ""
    property real pointSize: 15
    property string symbolScale: "medium"
    property color color: "white"
    property real value: -1
    property var keyline: undefined

    layer.enabled: keyline !== undefined
    layer.sourceRect: Qt.rect(-3, -3, width + 6, height + 6)
    layer.effect: Primitives.Keyline { color: root.keyline }

    readonly property real unit: pointSize / Logic.templatePointSize * Logic.scaleFactor(symbolScale)
    readonly property string directory: (Quickshell.env("XDG_DATA_HOME") || Quickshell.env("HOME") + "/.local/share") + "/sf-symbols"

    property var current: null
    property var previous: null
    // seconds into a replace; resting at the end means nothing is changing.
    property real elapsed: Logic.replaceSeconds

    readonly property var layout: Logic.plan(current, previous, unit, width, height)
    readonly property var groups: Logic.drawGroups(layout.incoming)

    implicitWidth: current ? current.width * unit : 0
    implicitHeight: current ? current.height * unit : 0

    // async: right after a path change, text() can still hold the previous
    // file, so the symbol is applied once the new one has loaded.
    FileView {
        id: file
        path: root.name.length > 0 ? root.directory + "/" + root.name + ".svg" : ""
        printErrors: false
        onLoaded: {
            try {
                root.show(Logic.loadSymbol(root.name, () => file.text()));
            } catch (error) {
                console.warn("Symbol:", root.name, error.message);
            }
        }
        onLoadFailed: console.warn("Symbol: no", root.name, "in", root.directory)
    }

    function show(next) {
        if (next === root.current) return;
        if (root.current && next) {
            root.previous = root.current;
            replace.restart();
        }
        root.current = next;
    }

    NumberAnimation {
        id: replace
        target: root
        property: "elapsed"
        from: 0
        to: Logic.replaceSeconds
        duration: Logic.replaceSeconds * 1000
        onFinished: root.previous = null
    }

    component Layer: SymbolLayer {
        width: root.width
        height: root.height
        color: root.color
    }

    Repeater {
        model: root.layout.outgoing

        Layer {
            required property var modelData
            placed: modelData
            strength: Logic.layerOpacity(modelData.layer, root.value)
            presence: Logic.outgoing(root.elapsed)
        }
    }

    // each run of layers is cut by the clear-behind layers painted after it:
    // the gap around a slash, or a battery's outline over its fill.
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
                // MultiEffect's default thresholds (0..1, no spread) give a clean
                // cut that matches AppKit. raising maskThresholdMax/spread let the
                // slash's gap fill back in, leaving only a faint outline.
                maskSource: cutters
            }

            Repeater {
                model: group.modelData.painted

                Layer {
                    required property var modelData
                    placed: modelData
                    strength: Logic.placedOpacity(modelData, root.value, slide) * modelData.layer.opacity
                    presence: modelData.from ? 1 : Logic.incoming(root.elapsed)
                    slide: Logic.sliding(root.elapsed)
                }
            }

            Item {
                id: cutters
                anchors.fill: parent
                visible: false
                layer.enabled: true

                Repeater {
                    model: group.modelData.cutters

                    Layer {
                        required property var modelData
                        placed: modelData
                        color: "black"
                        presence: modelData.from ? 1 : Logic.incoming(root.elapsed)
                        slide: Logic.sliding(root.elapsed)
                    }
                }
            }
        }
    }
}
