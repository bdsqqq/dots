// Symbol.qml
// an SF Symbol drawn from Apple's own vector layers: hierarchical opacity,
// variable value (volume bars), slash cutouts, and SF Symbols-style replace
// when `name` changes (shared shapes slide, the rest shrink and fade, slashes
// draw on), but only one already on screen: a symbol that appears, or whose
// first real name comes in, is just there. see SymbolLogic.js (parse.ts) for the data and timing.
//
// the SVGs come from the private private-assets repo (extract.swift, nix
// links them to $XDG_DATA_HOME/sf-symbols). a missing one draws nothing and
// warns once.
//
// @prop name - SF Symbol name, one of names.ts
// @prop pointSize - like a font's: 13 draws the template's own size
// @prop symbolScale - "small" | "medium" | "large", apple's optical scales
// @prop value - 0..1 lights variable layers up to it; -1 shows no value
// @prop known - `name` and `value` are read, not stand-ins (primitives/Settled.qml)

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
    property bool known: true

    Primitives.Settled {
        id: settled
        item: root
        known: root.known
        onOnChanged: if (!on) root.settle()
    }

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

    // read in place, so a glyph changes in the same frame as what is around it.
    // each is a few kB, once per shell (loadSymbol).
    FileView {
        id: file
        preload: false
        blockAllReads: true
        printErrors: false
    }
    onNameChanged: load()
    Component.onCompleted: load()

    function load() {
        if (name.length === 0) return show(null);
        try {
            show(Logic.loadSymbol(name, () => {
                file.path = directory + "/" + name + ".svg";
                return file.text();
            }));
        } catch (error) {
            console.warn("Symbol: can't draw", name, "from", directory + ":", error.message);
            // nothing, not the last one: that says something else.
            show(null);
        }
    }

    function show(next) {
        if (next === root.current) return;
        if (root.current && next && settled.on) {
            root.previous = root.current;
            replace.restart();
        } else {
            settle();
        }
        root.current = next;
    }

    // a replace under way is over.
    function settle() {
        replace.stop();
        elapsed = Logic.replaceSeconds;
        previous = null;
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
        eases: settled.on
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
                // the mask's texture: only where there is something to cut.
                layer.enabled: group.modelData.cutters.length > 0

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
