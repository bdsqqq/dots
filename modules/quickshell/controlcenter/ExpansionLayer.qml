// ExpansionLayer.qml
// one expansion over the control center's grid (../docs/CONTROLS.md, "place
// it"): the source slot keeps its rect, nothing reflows. a level-3 glass card
// (../docs/MATERIAL.md, "surfaces and stacks") lifts into this layer, above
// the grid, and grows from the source rect to expandRect(source, preferred,
// panel) as liquid: one distance field, the slot's rounded rect smooth-min'd
// with the moving card's (goo.ts gooFrame), on an underdamped spring
// (gooSpring, ω 2π/.46, ζ .68). the tile stretches into the card, the neck
// thins as it opens and the card settles with a few px of overshoot; collapse
// runs the same spring back. one rim follows the whole field.
//
// glass on glass: the card refracts a blurred, live capture of `grid` (the
// tiles and their glass, levels 1-2, without this layer: no recursion) over
// the frozen backdrop, and darkens only what's under the lens (the shader's
// `dim`), with its own soft shadow. no panel-wide fill.
//
// ink: the source's face and the card's content are separate sprites at
// fixed anchors (grid.ts crossfade), clipped to the field's outline by
// goomask.frag while the spring runs; settled, by nothing.
//
// nothing here exists while collapsed: the loader, the glass, the grid
// capture and the face's ShaderEffectSource load when `shown` turns on and
// unload once the spring settles at 0. settled open, nothing ticks: the
// capture and the face go static, the ink's clip layer turns off.
//
// place it as a sibling above the grid's item (not inside it), filling the
// window's content.
//
// @prop shown - open; false runs the collapse
// @prop source - the source slot's rect, in this item's coordinates
// @prop sourceRadius, radius - the outline's radius at rest and open, capped at
//   half the short side
// @prop sourceItem - the slot's face, drawn into the card while it morphs and
//   hidden in the grid meanwhile (its glass outline is the caller's to drop)
// @prop grid - the item holding levels 1-2 (tiles and their glass), sharing
//   this item's coordinates; captured live while the card moves
// @prop panel - the rect the card stays inside, this item's coordinates
// @prop preferredWidth - the card's width open; its height is the content's
// @prop content - a Component: the card's body, laid out once at the open
//   width; its implicitHeight sizes the card (scrolls past the panel). the
//   detail cards load through this, nothing else
// @prop backdrop - the window's GlassBackdrop texture
// @prop active - read-only: the layer exists (shown or still collapsing)
// @prop progress - read-only: the spring, clamped to 0..1
// @prop cardRect - read-only: the card's current rect, or null
// @prop metrics - read-only: the card's open radii as Frame metrics, the
//   `outer` for rows inside the content, or null
// @fn snapClosed() - drop the layer now, no collapse (the panel hid)
// @signal dismissed - tap outside the card, Esc or back: the caller closes
// @signal closed - settled back in the slot; the caller may drop the source

import QtQuick
import QtQuick.Window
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
    property Item grid: null
    property var panel: null
    property real preferredWidth: 0
    property Component content: null
    property Item backdrop: null

    readonly property bool active: loader.active
    readonly property real progress: motion.progress
    readonly property var cardRect: loader.item ? loader.item.frame.card : null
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
        omega: Grid.gooSpring.omega
        zeta: Grid.gooSpring.zeta
        onHidden: root.closed()
    }

    Loader {
        id: loader
        anchors.fill: parent
        active: root.source !== null && root.panel !== null && (root.shown || motion.position !== 0 || !motion.settled)

        sourceComponent: Item {
            id: xp

            readonly property var spec: Design.Theme.t.liquidGlass
            readonly property real m: motion.position
            readonly property bool moving: !motion.settled
            readonly property var fade: Grid.crossfade(Math.min(Math.max(m, 0), 1))
            readonly property var target: Grid.expandRect(root.source, {
                width: root.preferredWidth,
                height: list.contentHeight
            }, root.panel)
            readonly property var frame: Grid.gooFrame(root.source, target, root.sourceRadius, root.radius, m)
            readonly property real openRadius: Math.min(root.radius, target.width / 2, target.height / 2)
            readonly property var metrics: ({ topLeft: openRadius, topRight: openRadius, bottomRight: openRadius, bottomLeft: openRadius, padding: 0, border: 0 })
            // everything this expansion can touch, fixed while it lasts: both
            // endpoints, the overshoot and smooth-min reach, the shadow and the
            // blur's taps. the glass, the grid capture and the ink's clip all
            // size to it, so nothing reallocates per frame.
            readonly property var area: {
                const r = Grid.growRect(Grid.unionRect(root.source, target), spec.spill + Grid.gooOvershoot + Grid.gooMerge / 4)
                return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }
            }
            readonly property real pixelRatio: Window.window ? Window.window.devicePixelRatio : 1
            function local(r) { return Qt.vector4d(r.x - area.x, r.y - area.y, r.width, r.height) }

            // the tap-outside catcher; it and the grid's scroll lock hold
            // through the collapse. the window's mask bounds it.
            MouseArea {
                anchors.fill: parent
                onClicked: if (root.shown) root.dismissed()
            }

            // levels 1-2 under the card, half-res, live only while the card
            // moves: then it freezes with the grid it last saw.
            ShaderEffectSource {
                id: capture
                visible: false
                sourceItem: root.grid
                hideSource: false
                live: xp.moving
                recursive: false
                sourceRect: Qt.rect(xp.area.x, xp.area.y, xp.area.width, xp.area.height)
                textureSize: Qt.size(Math.ceil(xp.area.width * xp.pixelRatio / 2), Math.ceil(xp.area.height * xp.pixelRatio / 2))
                mipmap: false
                smooth: true
            }

            ShaderEffectSource {
                id: blank
                width: 1
                height: 1
                visible: false
                hideSource: true
                sourceItem: Rectangle { width: 1; height: 1; color: "black" }
            }

            // the glass: one field, one rim, shadow and local dim
            // (googlass.frag; uniforms named as there).
            ShaderEffect {
                x: xp.area.x
                y: xp.area.y
                width: xp.area.width
                height: xp.area.height

                readonly property size size: Qt.size(width, height)
                readonly property vector4d tail: xp.local(xp.frame.source)
                readonly property vector4d card: xp.local(xp.frame.card)
                readonly property point radii: Qt.point(xp.frame.sourceRadius, xp.frame.cardRadius)
                readonly property real merge: xp.frame.merge
                readonly property real optical: xp.frame.optical
                readonly property point origin: {
                    if (!root.backdrop) return Qt.point(0, 0)
                    const o = root.mapToItem(root.backdrop, 0, 0)
                    return Qt.point(o.x + xp.area.x, o.y + xp.area.y)
                }
                readonly property size backdropSize: root.backdrop ? Qt.size(root.backdrop.width, root.backdrop.height) : Qt.size(1, 1)
                readonly property real hasBackdrop: root.backdrop ? 1 : 0
                readonly property Item backdropSource: root.backdrop ?? blank
                readonly property point gridOrigin: Qt.point(0, 0)
                readonly property size gridSize: Qt.size(width, height)
                readonly property real hasGrid: root.grid ? 1 : 0
                readonly property Item gridSource: root.grid ? capture : blank
                readonly property real blur: 10
                readonly property real dim: 0.3
                readonly property vector4d veil: Qt.vector4d(xp.spec.clearVeil, xp.spec.clearLift, 0, 0)
                readonly property vector4d bevel: Qt.vector4d(xp.spec.bevelMax, xp.spec.bevelShare, xp.spec.bevelDepth, 0)
                readonly property real refraction: xp.spec.refraction
                readonly property real ior: xp.spec.ior
                readonly property vector4d rim: Qt.vector4d(xp.spec.rimLit, xp.spec.rimBottom, xp.spec.rimQuiet, xp.spec.rimDamp)
                readonly property real fresnel: xp.spec.fresnel
                readonly property real contact: xp.spec.contact
                readonly property real glare: xp.spec.glare
                readonly property real glareRadius: xp.spec.glareRadius
                readonly property point light: Qt.point(-Math.SQRT1_2, -Math.SQRT1_2)
                readonly property real shadow: xp.spec.shadow
                readonly property real shadowRadius: xp.spec.shadowRadius
                readonly property point shadowOffset: Qt.point(0, xp.spec.shadowOffsetY)

                fragmentShader: Qt.resolvedUrl("../primitives/shaders/googlass.frag.qsb")
            }

            // taps on the card's own empty space stay on the card.
            MouseArea {
                x: xp.frame.card.x
                y: xp.frame.card.y
                width: xp.frame.card.width
                height: xp.frame.card.height
            }

            // the ink: each endpoint laid out once at its own rect, clipped to
            // the field while it moves; settled, drawn straight.
            Item {
                id: inkArea
                x: xp.area.x
                y: xp.area.y
                width: xp.area.width
                height: xp.area.height
                layer.enabled: xp.moving
                layer.effect: ShaderEffect {
                    readonly property size size: Qt.size(inkArea.width, inkArea.height)
                    readonly property vector4d tail: xp.local(xp.frame.source)
                    readonly property vector4d card: xp.local(xp.frame.card)
                    readonly property point radii: Qt.point(xp.frame.sourceRadius, xp.frame.cardRadius)
                    readonly property real merge: xp.frame.merge
                    fragmentShader: Qt.resolvedUrl("../primitives/shaders/goomask.frag.qsb")
                }

                // the slot's face, leaving: hidden in the grid while the card
                // carries it; static once it's faded.
                ShaderEffectSource {
                    x: root.source.x - xp.area.x
                    y: root.source.y - xp.area.y + xp.fade.from.y
                    width: root.source.width
                    height: root.source.height
                    sourceItem: root.sourceItem
                    hideSource: true
                    live: xp.fade.from.opacity > 0
                    visible: xp.fade.from.opacity > 0
                    opacity: xp.fade.from.opacity
                    scale: xp.fade.from.scale
                    transformOrigin: Item.Top
                }

                // the card's content, arriving, at the open rect.
                FocusScope {
                    id: open
                    x: xp.target.x - xp.area.x
                    y: xp.target.y - xp.area.y + xp.fade.to.y
                    width: xp.target.width
                    height: xp.target.height
                    opacity: xp.fade.to.opacity
                    scale: xp.fade.to.scale
                    transformOrigin: Item.Top
                    focus: true
                    // opacity doesn't stop input: while collapsing (or not yet
                    // fully in), the rows can't be tapped.
                    enabled: root.shown && xp.fade.to.opacity >= 0.999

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

            Component.onCompleted: open.forceActiveFocus()
        }
    }
}
