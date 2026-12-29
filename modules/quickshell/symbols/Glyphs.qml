pragma Singleton

// Glyphs.qml
// what every Symbol shares: the reader, one path per layer, and the parts a
// symbol is put together from. a Component or a Repeater in Symbol.qml itself
// is paid for by each icon; here once per shell.

import QtQuick
import QtQuick.Effects
import QtQuick.Shapes
import Quickshell
import Quickshell.Io
import "SymbolLogic.js" as Logic

QtObject {
    id: root

    readonly property string directory: (Quickshell.env("XDG_DATA_HOME") || Quickshell.env("HOME") + "/.local/share") + "/sf-symbols"
    // path data -> its PathSvg. not by layer: qml copies objects here and there.
    readonly property var paths: new Map()

    // read in place, so a glyph changes in the same frame as what is around it.
    // each is a few kB, once per shell (loadSymbol).
    readonly property FileView file: FileView {
        preload: false
        blockAllReads: true
        printErrors: false
    }

    function load(name: string): var {
        return Logic.loadSymbol(name, () => {
            file.path = directory + "/" + name + ".svg"
            return file.text()
        })
    }

    function changing(symbol: Item, value: real): Item {
        return live.createObject(symbol, { symbol: symbol, value: value })
    }

    // an element can be in any number of paths.
    function svg(d: string): PathSvg {
        let made = paths.get(d)
        if (!made) paths.set(d, made = element.createObject(root, { path: d }))
        return made
    }

    function still(parent: Item, symbol: Item, layer: var, cuts: bool): Item {
        const made = resting.createObject(parent, { symbol: symbol, cuts: cuts === true })
        // given to createObject, it would be copied.
        made.path = layer
        return made
    }

    function cutRun(symbol: Item, group: var): Item {
        const made = cut.createObject(symbol, { symbol: symbol })
        for (const layer of group.painted) still(made, symbol, layer)
        for (const layer of group.cutters) still(made.cutters, symbol, layer, true)
        return made
    }

    readonly property Component live: Component { SymbolChange {} }

    readonly property Component element: Component { PathSvg {} }

    readonly property Component resting: Component { StillLayer {} }

    // a run cut by the clear-behind layers painted after it: the gap around a
    // slash, or a battery's outline over its fill.
    readonly property Component cut: Component {
        Item {
            id: group
            required property Item symbol
            readonly property alias cutters: cutters
            // under what is painted after it.
            z: -1
            // `?.`: destroyed, it is blank to its own bindings before it is gone.
            width: symbol?.width ?? 0
            height: symbol?.height ?? 0
            layer.enabled: true
            layer.effect: MultiEffect {
                maskEnabled: true
                maskInverted: true
                // MultiEffect's default thresholds (0..1, no spread) give a clean
                // cut that matches AppKit. raising maskThresholdMax/spread let the
                // slash's gap fill back in, leaving only a faint outline.
                maskSource: cutters
            }
            Item {
                id: cutters
                width: group.width
                height: group.height
                visible: false
                layer.enabled: true
            }
        }
    }
}
