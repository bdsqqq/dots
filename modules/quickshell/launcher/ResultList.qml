// ResultList.qml
// presentation only: renders the rows it is given and reports activation.
// why: what a row is and what it does lives in results.ts; this list has no
//      opinion on apps vs commands and can show any supplied rows.
// not a ListView: that one throws its delegates away with every new array, all
// of them for each key typed. rows are all as tall, so a screenful of slots is
// placed by arithmetic, and only told what to show.
//
// @prop rows - array of results.ts Result { key, title, subtitle, icon, action }
//   icon is { kind: "app", name } or { kind: "symbol", name } (an SF Symbol)
// @prop currentIndex - keyboard-highlighted row
// @prop outer - metrics of the frame the list sits in; row highlights nest in
//   it (flush with its content edge, so a 24 / 8 panel gives them 16)
// @prop ink - colours for labels, symbols and highlights (the panel's)
// @prop count, forceLayout(), positionViewAtIndex() - as a ListView's; it is
//   always laid out
// @signal activated(row) - a row was tapped/clicked or chosen with enter

import QtQuick
import Quickshell
import Quickshell.Widgets
import "../design" as Design
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Frames
import "../symbols" as Symbols

Flickable {
    id: root

    property var rows: []
    property int currentIndex: 0
    property var outer: null
    property var ink: Design.Theme.t.ink
    // 44 is apple's minimum touch target; smaller rows are hard to tap on the handheld.
    readonly property int rowHeight: 44
    readonly property int spacing: 2
    readonly property int count: rows.length

    signal activated(var row)

    contentHeight: Math.max(0, count * (rowHeight + spacing) - spacing)
    clip: true
    // flick is the touch path: the reason this launcher exists.
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.VerticalFlick

    function forceLayout(): void {}
    function positionViewAtIndex(index: int, mode: int): void {
        const top = index * (rowHeight + spacing)
        const at = mode === ListView.End ? top + rowHeight - height : mode === ListView.Center ? top + (rowHeight - height) / 2 : top
        contentY = Math.max(-topMargin, Math.min(contentHeight + bottomMargin - height, at))
    }

    // the first row in view, and enough slots for every one from there. they
    // are kept when the list gets shorter, for the next key.
    readonly property int first: Math.max(0, Math.floor(contentY / (rowHeight + spacing)))
    property int room: 0
    onHeightChanged: room = Math.max(room, Math.ceil(height / (rowHeight + spacing)) + 1)
    onFirstChanged: fill(false)

    // counts the times the rows were replaced: a press is for the ones it was on.
    property int edition: 0
    onRowsChanged: { edition++; fill(true) }

    function fill(anew: bool): void {
        for (let i = 0; i < slots.count; i++) place(slots.itemAt(i), i, anew)
        Qt.callLater(root.seen)
    }
    // what a slot was told since the last frame is there at once; after that a
    // change of its highlight is one to animate. the current row is told last.
    function seen(): void {
        for (let i = 0; i < slots.count; i++) slots.itemAt(i).fresh = false
    }
    // slot i has every room-th row, so scrolling by one changes one slot.
    function place(slot: Item, i: int, anew: bool): void {
        if (!slot) return
        const index = i + room * Math.ceil((first - i) / room)
        if (!anew && slot.index === index) return
        slot.fresh = true
        // out of the scene and back, as new as a new delegate. qt gives an item
        // with much in it a matrix of its own, for good, once it moves; text on
        // half a pixel, as here at 1.5x, then rounds the other way. all but its
        // MouseArea, which would forget a pointer resting on it.
        slot.body.parent = null
        // one with nothing to show keeps what it had: it costs nothing there.
        if (index < rows.length) slot.modelData = rows[index]
        slot.index = index
        slot.body.parent = slot
    }

    // the same for each row, a highlight as wide as the list.
    readonly property var metrics: {
        const field = { radius: Design.Theme.t.radiusSm, padding: 0, border: 0 }
        return Frames.resolveFrame(Object.assign(field, { margin: 0, mask: Frames.allCorners, fit: "nested", outer: outer, width: width, height: rowHeight }))
    }

    Repeater {
        id: slots
        model: root.room
        onItemAdded: (i, item) => { root.place(item, i, true); Qt.callLater(root.seen) }

        Item {
            id: item

            property var modelData: null
            property int index: 0
            // "enter" rows open a step; a chevron says so before tapping.
            readonly property bool opensStep: modelData !== null && modelData.action.kind === "enter"
            property bool app: false
            property bool fresh: true

            // only what this row draws: the other keeps its picture for later.
            onModelDataChanged: {
                app = modelData.icon.kind === "app"
                if (app) picture.source = Quickshell.iconPath(modelData.icon.name, "application-x-executable")
                else glyph.name = modelData.icon.name
            }

            visible: modelData !== null && index < root.count
            y: index * (root.rowHeight + root.spacing)
            width: root.width
            height: root.rowHeight

            readonly property Item body: Item {
                parent: item
                width: item.width
                height: item.height

                // a primitives/Frame.qml highlight, without what only other frames use.
                Rectangle {
                    id: face
                    readonly property color paint: tap.held ? root.ink.pressed
                        : (item.index === root.currentIndex || tap.containsMouse) ? root.ink.hover
                        : "transparent"
                    anchors.fill: parent
                    topLeftRadius: root.metrics.topLeft
                    topRightRadius: root.metrics.topRight
                    bottomRightRadius: root.metrics.bottomRight
                    bottomLeftRadius: root.metrics.bottomLeft
                    color: paint

                    Behavior on color {
                        enabled: !item.fresh
                        onEnabledChanged: if (!enabled) face.color = Qt.binding(() => face.paint)
                        ColorAnimation { duration: Design.Theme.t.durationFast }
                    }
                }

                // apps keep their own themed icon; shell actions draw an SF Symbol in
                // the text colour, so they follow light/dark mode.
                Item {
                    id: icon
                    anchors.left: parent.left
                    anchors.leftMargin: Design.Theme.t.space2
                    anchors.verticalCenter: parent.verticalCenter
                    width: 24
                    height: 24

                    IconImage {
                        id: picture
                        // not anchors: its size is what it asks the theme for, and
                        // filled later it would load 0, then 24 by 0, then this.
                        width: 24
                        height: 24
                        visible: item.app
                    }

                    Symbols.PlainSymbol {
                        id: glyph
                        width: 24
                        height: 24
                        visible: !item.app
                        pointSize: 15
                        color: root.ink.fg
                    }
                }

                Column {
                    anchors.left: icon.right
                    anchors.leftMargin: Design.Theme.t.space2
                    anchors.right: chevron.left
                    anchors.rightMargin: Design.Theme.t.space2
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 0

                    Primitives.T {
                        width: parent.width
                        text: item.modelData?.title ?? ""
                        ink: root.ink
                        // a device's own name can carry line breaks.
                        maximumLineCount: 1
                        wrapMode: Text.NoWrap
                        elide: Text.ElideRight
                    }

                    Primitives.T {
                        width: parent.width
                        visible: text.length > 0
                        text: item.modelData?.subtitle ?? ""
                        ink: root.ink
                        tone: "muted"
                        size: "bodySm"
                        elide: Text.ElideRight
                    }
                }

                Symbols.PlainSymbol {
                    id: chevron
                    anchors.right: parent.right
                    anchors.rightMargin: Design.Theme.t.space2
                    anchors.verticalCenter: parent.verticalCenter
                    width: item.opensStep ? 12 : 0
                    height: 16
                    visible: item.opensStep
                    name: "chevron.right"
                    pointSize: 11
                    color: root.ink.muted
                }
            }

            MouseArea {
                id: tap
                // a slot can be another row by the release: that one wasn't pressed.
                property int edition: 0
                property int at: 0
                readonly property bool same: edition === root.edition && at === item.index
                readonly property bool held: pressed && same
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onPressed: { edition = root.edition; at = item.index }
                onClicked: if (same) root.activated(item.modelData)
            }
        }
    }
}
