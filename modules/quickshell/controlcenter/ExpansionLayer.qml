// ExpansionLayer.qml
// one expansion over the control center's grid (../docs/CONTROLS.md, "place
// it"): the source slot keeps its rect, nothing reflows. a glass card lifts
// into this layer, above the grid, and grows from the source rect to
// expandRect(source, preferred, panel) on the GlassMotion spring (ω 22, ζ 1),
// x/y/w/h and radii interpolated (grid.ts morphRect), the source's face and
// the card's content crossfading about fixed anchors (grid.ts crossfade).
// collapse runs the same spring back into the slot.
//
// nothing here exists while collapsed: the loader, the card's glass and the
// face's ShaderEffectSource load when `shown` turns on and unload once the
// spring settles at 0. settled open, nothing ticks (the face's texture goes
// static once its ink has faded out).
//
// glass on glass is approximate for now: the card refracts the same frozen
// backdrop as the tiles, not the tiles under it (the live grid layer is a
// later slice), and a flat dim over the grid behind it, ramped with the
// spring, keeps its content legible.
//
// place it as a sibling above the grid, filling the window's content.
//
// @prop shown - open; false runs the collapse
// @prop source - the source slot's rect, in this item's coordinates
// @prop sourceRadius, radius - the outline's radius at rest and open; Frame
//   caps each at half the short side
// @prop sourceItem - the slot's face, drawn into the card while it morphs and
//   hidden in the grid meanwhile (its glass outline is the caller's to drop)
// @prop panel - the rect the card stays inside, this item's coordinates
// @prop preferredWidth - the card's width open; its height is the content's
// @prop content - a Component, laid out once at the open width
// @prop backdrop - the window's GlassBackdrop texture
// @prop dimRect - the grid's extent (unused while there is no dim; kept for local dimming)
// @prop active - read-only: the layer exists (shown or still collapsing)
// @prop progress - read-only: the spring, clamped to 0..1
// @prop cardRect - read-only: the card's current rect, or null
// @prop metrics - read-only: the card's resolved radii (Frame.metrics), the
//   `outer` for rows inside the content, or null
// @fn snapClosed() - drop the layer now, no collapse (the panel hid)
// @signal dismissed - tap outside the card, Esc or back: the caller closes
// @signal closed - settled back in the slot; the caller may drop the source

import QtQuick
import "../design" as Design
import "../primitives" as Primitives
import "GridLogic.js" as Grid

Item {
    id: root

    property bool shown: false
    property var source: null
    property real sourceRadius: 32
    property real radius: 32
    property Item sourceItem: null
    property var panel: null
    property real preferredWidth: 0
    property Component content: null
    property Item backdrop: null
    property var dimRect: null

    readonly property bool active: loader.active
    readonly property real progress: motion.progress
    readonly property var cardRect: loader.item ? loader.item.rect : null
    readonly property var metrics: loader.item ? loader.item.metrics : null
    readonly property var ink: Design.Theme.t.glassInk

    function snapClosed(): void {
        motion.snap(0)
    }

    signal dismissed()
    signal closed()

    Primitives.GlassMotion {
        id: motion
        shown: root.shown
        onHidden: root.closed()
    }

    Loader {
        id: loader
        anchors.fill: parent
        active: root.source !== null && root.panel !== null && (root.shown || motion.position > 0 || !motion.settled)

        sourceComponent: Item {
            id: layer

            readonly property real m: motion.position
            readonly property var ink: Grid.crossfade(m)
            readonly property var target: Grid.expandRect(root.source, {
                width: root.preferredWidth,
                height: list.contentHeight
            }, root.panel)
            readonly property var rect: Grid.morphRect(root.source, target, m)
            readonly property var metrics: card.metrics

            // the grid behind the card: dimmed (one flat fill, no extra pass)
            // and the tap-outside catcher. the window's mask bounds it.
            MouseArea {
                anchors.fill: parent
                enabled: root.shown
                onClicked: root.dismissed()

                // no fill behind the card: a panel-wide dim joins the gaps
                // into one slab (MATERIAL.md: no enclosing slab). the card's
                // own shadow separates it; local dimming comes with the
                // glass-on-glass card.
            }

            Primitives.Frame {
                id: card
                x: layer.rect.x
                y: layer.rect.y
                width: layer.rect.width
                height: layer.rect.height
                material: "glass"
                tint: "clear"
                backdrop: root.backdrop
                padding: 0
                radius: Grid.mix(root.sourceRadius, root.radius, Math.min(Math.max(layer.m, 0), 1))

                Item {
                    anchors.fill: parent
                    // taps on the card's own empty space stay on the card.
                    MouseArea { anchors.fill: parent }

                    // each endpoint laid out once at its own rect; this box
                    // (the card's moving outline) clips them.
                    Item {
                        anchors.fill: parent
                        clip: true

                        // the slot's face, leaving: hidden in the grid while
                        // the card carries it; static once it's faded.
                        ShaderEffectSource {
                            x: root.source.x - layer.rect.x
                            y: root.source.y - layer.rect.y + layer.ink.from.y
                            width: root.source.width
                            height: root.source.height
                            sourceItem: root.sourceItem
                            hideSource: true
                            live: layer.ink.from.opacity > 0
                            opacity: layer.ink.from.opacity
                            scale: layer.ink.from.scale
                            transformOrigin: Item.Top
                        }

                        // the card's content, arriving, at the open rect.
                        FocusScope {
                            id: open
                            x: layer.target.x - layer.rect.x
                            y: layer.target.y - layer.rect.y + layer.ink.to.y
                            width: layer.target.width
                            height: layer.target.height
                            opacity: layer.ink.to.opacity
                            scale: layer.ink.to.scale
                            transformOrigin: Item.Top
                            focus: true
                            // opacity doesn't stop input: while collapsing (or
                            // not yet fully in), the rows can't be tapped.
                            enabled: root.shown && layer.ink.to.opacity >= 0.999

                            Keys.onPressed: function(event) {
                                if (event.key === Qt.Key_Escape || event.key === Qt.Key_Back) {
                                    root.dismissed()
                                    event.accepted = true
                                }
                            }

                            // a list taller than the panel scrolls inside the card.
                            Flickable {
                                id: list
                                anchors.fill: parent
                                contentWidth: width
                                contentHeight: body.item ? body.item.implicitHeight : root.source.height
                                interactive: contentHeight > height
                                boundsBehavior: Flickable.StopAtBounds
                                clip: interactive

                                Loader {
                                    id: body
                                    width: list.width
                                    sourceComponent: root.content
                                }
                            }
                        }
                    }
                }
            }

            Component.onCompleted: open.forceActiveFocus()
        }
    }
}
