// Pages.qml
// the cards stacked on the control center's first one: what a row or cell in a
// card opens is a card of its own over it (../docs/FLUID.md, "layers under one
// finger"), an ExpansionLayer growing out of that row. the one below stays as it
// is. each goes on its own, the top one first, back into its row; without the
// first card none stays.
//
// an item that opens a view says so, `opens: "wifi"`, and is found by it, on the
// way out and again on the way back: a list may have moved or remade its rows
// meanwhile. one that is gone leaves its place.
//
// each card refracts everything below it, so what is below is one item: `holder`
// of a page holds the floor or the page before it, and its own card.
//
// @prop registry, deaf - deaf: a tap now is none (two fingers)
// @prop newHoldKey - a function: a DetailCard's `holdKey`, another each time
// @prop host - the panel's item; everything here shares its coordinates
// @prop base - the first card's ExpansionLayer
// @prop panel - its usable rect; each card is `step` px further in than the one
//   below, whose title stays in view (goo.ts stackPanel)
// @prop roam - each card's (ExpansionLayer.qml)
// @prop layers - read-only: every card's ExpansionLayer, topmost first, base last
// @prop views - read-only: what they show, bottom first, without the base's
// @prop topmost - read-only: the top open one's view, or ""
// @fn holderAt(i) - the item page i draws in, or the host past the last one: the
//   floor (grid and base card) is in 0
// @fn push(view) - open it over the top card; with others on their way in, after.
//   not one whose display is gone
// @fn close(i) - close page i and any over it
// @fn pop() - close the top one; false if there is none
// @fn clear() - drop them all now (the panel hid)
// @signal dropping(card) - that ExpansionLayer is about to go

import QtQuick
import "../controls" as Controls
import "../design" as Design
import "GridLogic.js" as Grid

Item {
    id: root

    required property var registry
    required property var newHoldKey
    property bool deaf: false
    required property Item host
    required property var base
    property var panel: null
    property Item backdrop: null
    property real roam: 0
    property int step: Design.Theme.t.space2

    readonly property var layers: {
        void revision
        const out = []
        for (let i = model.count - 1; i >= 0; i--) if (pages.itemAt(i)) out.push(pages.itemAt(i).card)
        out.push(base)
        return out
    }
    readonly property var views: {
        void revision
        const out = []
        for (let i = 0; i < model.count; i++) out.push(model.get(i).view)
        return out
    }
    readonly property string topmost: {
        void revision
        const i = topOpen()
        return i < 0 ? "" : model.get(i).view
    }
    // that card's about to be destroyed.
    signal dropping(var card)
    // itemAt and the model's rows aren't tracked.
    property int revision: 0
    // waits for the cards in its way.
    property string next: ""

    function topOpen(): int {
        for (let i = model.count - 1; i >= 0; i--) if (model.get(i).open) return i
        return -1
    }
    function layerAt(i: int): var {
        void revision
        return i < 0 ? base : pages.itemAt(i)?.card ?? null
    }
    function holderAt(i: int): Item {
        void revision
        return pages.itemAt(i)?.holder ?? host
    }
    function push(view: string): void {
        next = ""
        if (gone(view)) return
        const on = topOpen()
        if (on >= 0 && model.get(on).view === view) return
        if (on + 1 < model.count) {
            // the same one on its way in turns around.
            if (model.get(on + 1).view === view) set(on + 1, true)
            else next = view
            return
        }
        model.append({ view: view, open: true })
        revision++
    }
    function close(i: int): void {
        next = ""
        for (let j = model.count - 1; j >= i; j--) set(j, false)
    }
    function pop(): bool {
        if (next !== "") { next = ""; return true }
        const i = topOpen()
        if (i < 0) return false
        close(i)
        return true
    }
    function clear(): void {
        next = ""
        for (const card of layers) if (card !== base) dropping(card)
        model.clear()
        revision++
    }
    function set(i: int, open: bool): void {
        model.setProperty(i, "open", open)
        revision++
    }
    function closed(i: int): void {
        dropping(pages.itemAt(i).card)
        model.remove(i)
        revision++
        if (next === "" || topOpen() + 1 < model.count) return
        push(next)
    }

    // the item under `item` that opens `view`, or null.
    function opener(item: Item, view: string): Item {
        if (!item || !item.visible) return null
        if ("opens" in item && item.opens === view) return item
        for (let i = 0; i < item.children.length; i++) {
            const got = opener(item.children[i], view)
            if (got) return got
        }
        return null
    }
    // a page of a display that was unplugged closes; one turned off is still listed.
    function gone(view: string): bool {
        const list = registry.displaysList
        return view.indexOf("displays:") === 0 && !!list && list.length > 0 && !list.some(r => r.output === view.slice(9))
    }

    ListModel { id: model }
    Repeater {
        id: pages
        model: model
        onItemAdded: root.revision++
        onItemRemoved: root.revision++
        delegate: Item {
            id: page
            required property int index
            required property string view
            required property bool open
            readonly property var below: root.layerAt(index - 1)
            readonly property alias card: over
            readonly property alias holder: holder
            readonly property bool gone: root.gone(view)
            onGoneChanged: if (gone) root.close(index)

            property Item origin: null
            property var from: null
            property var first: null
            function locate(): void {
                const o = below ? root.opener(below.body, view) : null
                origin = o
                if (o) {
                    const r = o.mapToItem(root.host, 0, 0, o.width, o.height)
                    from = { x: r.x, y: r.y, width: r.width, height: r.height }
                } else if (from === null && below && below.target) {
                    // nothing there opens it (IPC): from under the header.
                    const t = below.target, pad = Design.Theme.t.space4
                    from = { x: t.x + pad, y: t.y + Grid.gooHeader, width: Math.max(1, t.width - pad * 2), height: 44 }
                }
            }
            Component.onCompleted: {
                locate()
                first = from
            }
            onOpenChanged: if (!open) locate()

            Item {
                id: holder
                parent: page.index < 0 ? null : root.holderAt(page.index + 1)
                width: root.host.width
                height: root.host.height
                ExpansionLayer {
                    id: over
                    // said, as what is under it is given this parent later.
                    z: 1
                    width: parent.width
                    height: parent.height
                    viewed: page.view
                    shown: page.open && page.below !== null && page.below.shown
                    // all of it going at once, this one is off the card it sat on.
                    opacity: page.below === null ? 0 : page.below.shown ? 1 : Math.min(1, page.below.progress * 2)
                    backdrop: root.backdrop
                    grid: page.index > 0 ? root.holderAt(page.index - 1) : root.floorItem
                    source: page.from
                    anchor: page.first
                    bare: true
                    covered: root.layers[0] !== over
                    // the delegate may show another view by now.
                    sourceItem: page.origin && page.origin.opens === page.view ? page.origin : null
                    sourceRadius: page.origin && "radius" in page.origin ? page.origin.radius : 14
                    radius: 32
                    panel: {
                        const p = root.panel, by = root.step * (page.index + 1)
                        return { x: p.x + by, y: p.y + by, width: p.width - by * 2, height: p.height - by * 2 }
                    }
                    under: page.below ? page.below.target : null
                    roam: root.roam
                    preferredWidth: panel.width
                    wanted: page.open ? "page" : ""
                    sourceKey: "page"
                    content: Item {
                        implicitHeight: body.implicitHeight
                        Controls.DetailCard {
                            id: body
                            x: Design.Theme.t.space4
                            width: parent.width - x * 2
                            registry: root.registry
                            readonly property bool scoped: page.view.indexOf("displays:") === 0
                            vertical: scoped ? "displays" : page.view
                            scope: scoped ? page.view.slice(9) : ""
                            holdKey: root.newHoldKey()
                            live: over.shown
                            ink: over.ink
                            outer: Object.assign({ topLeft: 32, topRight: 32, bottomRight: 32, bottomLeft: 32, border: 0 }, over.metrics ?? {}, { padding: Design.Theme.t.space4 })
                            openSettings: null
                            more: null
                            onBack: root.close(page.index)
                        }
                    }
                    onDismissed: root.pop()
                    onThrown: root.close(page.index)
                    onRequested: function(key) {
                        if (root.deaf) return
                        if (key === "") root.close(page.index)
                        else root.push(page.view)
                    }
                    onClosed: root.closed(page.index)
                }
            }
        }
    }
    // the grid and the base card in one.
    property Item floorItem: null
}
