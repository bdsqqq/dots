// PlainSymbol.qml
// a Symbol without a Settled of its own, half of what an icon costs: for one
// that never animates, or whose host has a Settled already.
//
// @prop settled - says when a change animates: a primitives/Settled.qml for the
//   same item, or null: every change is there at once
// the rest are Symbol.qml's.

import QtQuick
import "SymbolLogic.js" as Logic

Item {
    id: root

    property string name: ""
    property real pointSize: 15
    property string symbolScale: "medium"
    property color color: "white"
    property real value: -1
    property QtObject settled: null
    readonly property bool eases: settled !== null && settled.on
    onEasesChanged: if (!eases) settle()

    readonly property real unit: pointSize / Logic.templatePointSize * Logic.scaleFactor(symbolScale)

    property var current: null
    property var previous: null
    // seconds into a replace; resting at the end means nothing is changing.
    property real elapsed: Logic.replaceSeconds
    // where its paths go, at rest.
    readonly property var placed: Logic.placePaths(current, unit, width, height)

    // at rest `first` and `others` draw it, a layer each; while it changes,
    // `change` alone (Glyphs.qml).
    property var others: []
    property Item change: null

    // most symbols have one layer, and need nothing made for another.
    StillLayer { id: first; symbol: root }

    // the value it showed last, for the next one to ease from.
    property real shown: -1

    implicitWidth: current ? current.width * unit : 0
    implicitHeight: current ? current.height * unit : 0

    onNameChanged: {
        if (name.length === 0) return show(null)
        try {
            show(Glyphs.load(name))
        } catch (error) {
            console.warn("Symbol: can't draw", name, "from", Glyphs.directory + ":", error.message)
            // nothing, not the last one: that says something else.
            show(null)
        }
    }

    function show(next) {
        if (next === current) return
        if (current && next && eases) {
            // one under way isn't over while its layers are swapped and it restarts.
            if (change) change.held = true
            previous = current
            const moving = begin(value)
            current = next
            moving.restart()
        } else {
            settle()
            current = next
            draw()
        }
    }

    onValueChanged: {
        const from = shown
        shown = value
        if (change || !eases || !current || !Logic.valueShows(current, from, value)) return
        begin(from).held = false
    }

    // hands over to `change`, which starts out looking as it did at `from`.
    function begin(from) {
        if (change) return change
        change = Glyphs.changing(root, from)
        change.value = Qt.binding(() => value)
        clear()
        return change
    }

    // a change under way is over.
    function settle() {
        if (change) rest()
    }

    function rest() {
        const over = change
        if (!over) return
        change = null
        over.visible = false
        over.destroy()
        elapsed = Logic.replaceSeconds
        previous = null
        draw()
    }

    function draw() {
        clear()
        if (!current) return
        const made = []
        // what nothing cuts comes last, and only once.
        for (const group of Logic.stillGroups(current)) {
            if (group.cutters.length > 0) made.push(Glyphs.cutRun(root, group))
            else group.painted.forEach((layer, i) => i === 0 ? first.path = layer : made.push(Glyphs.still(root, root, layer)))
        }
        others = made
    }

    function clear() {
        first.path = null
        for (const item of others) {
            item.visible = false
            item.destroy()
        }
        others = []
    }
}
