// ExpansionLayer.qml
// one expansion over the control center's grid (../docs/CONTROLS.md, "place
// it"): the source slot keeps its rect, nothing reflows. a level-3 glass card
// (../docs/MATERIAL.md, "surfaces and stacks") lifts into this layer, above
// the grid, and grows from the source rect to expandRect(source, preferred,
// panel). it is the tile itself: one rounded rect on an underdamped spring
// (goo.ts gooFrame, gooSpring, ω 2π/.46, ζ .68) that settles with a few px of
// overshoot; collapse runs the same spring back. where it came from nothing is
// drawn until it has landed there.
//
// glass on glass: the card refracts a blurred, live capture of `grid` (the
// tiles and their glass, levels 1-2, without this layer: no recursion) over
// the frozen backdrop, and darkens only what's under the lens (the shader's
// `dim`), with its own soft shadow. no panel-wide fill.
//
// ink: the source's face and the card's content are each laid out once, at the
// source's and the open rect, and drawn onto the card's rect as it is now: moved,
// scaled and stretched with it, blurred and faded by grid.ts crossfade. while
// anything moves each is a texture, made once, and goomask.frag rounds them off
// at the card's outline; settled, the content draws straight, at scale 1.
//
// nothing here exists while collapsed: the loader, the glass, the grid
// capture and the face's ShaderEffectSource load when `shown` turns on and
// unload once the spring settles at 0. settled open, nothing ticks: the face
// goes static, the ink's clip layer turns off, and the grid capture, live,
// re-renders only when the grid's scene changes (a static desktop: never).
//
// a finger may take it either way along y, also mid-morph (`sheet`, dragged by
// the window's SlideDrag): the card stretches off its place (../primitives/material.ts)
// and gets out of shape (goo.ts gooLean), the morph waiting where it was. how far and fast the finger went
// decides whether a release springs it home or into the slot.
//
// input: the rows wait until the card has arrived (goo.ts
// contentInteractive) and fill the live card rect, so a partly open card never
// takes a tap outside it.
//
// cards stack: one that opens out of a row in another is a layer of its own
// over it, whose `grid` is everything below, that card included
// (../ControlCenter.qml `pages`). what is below holds still, so its capture is
// drawn once, not per frame.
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
// @prop bare - the source has no glass of its own (a row in a card): the card's
//   glass comes and goes with the morph
// @prop anchor - what the open rect is placed by, if not where `source` is now
// @prop target - read-only: the card's open rect, or null
// @prop body - read-only: the card's content item, or null
// @prop grid - the item holding levels 1-2 (tiles and their glass), sharing
//   this item's coordinates; captured live while the card moves
// @prop panel - the rect the card stays inside, this item's coordinates
// @prop preferredWidth - the card's width open; its height is the content's
// @prop content - a Component: the card's body, laid out once at the open
//   width; its implicitHeight sizes the card (scrolls past the panel). the
//   detail cards load through this, nothing else
// @prop backdrop - the window's GlassBackdrop texture
// @prop roam - the furthest fingers are expected to stretch it, px: past it, it is cut
// @prop active - read-only: the layer exists (shown or still collapsing)
// @prop sheet - read-only: the card's primitives/Slide.qml, for the finger on it
// @fn covers(x, y) - the card, as it is now, is under that point of this item
// @prop progress - read-only: the spring, clamped to 0..1
// @prop cardRect - read-only: the card's current rect, or null
// @prop scrolls - read-only: the card's content is taller than the card
// @prop pinned - a finger has the card by its header: its content doesn't scroll
// @fn scrollsAt(x, y) - a drag from that point of the card scrolls it: anywhere on
//   one that scrolls but its header
// @prop under - the open rect of the card it is stacked on, whose title stays in
//   view (goo.ts stackPanel), or null
// @prop metrics - read-only: the card's open radii as Frame metrics, the
//   `outer` for rows inside the content, or null
// @fn snapClosed() - drop the layer now, no collapse (the panel hid)
// @prop covered - another card is over this one: its rows are off until it's gone,
//   and what a finger had pressed in them lets go
// @prop wanted - the caller's requested key ("" none), for routing taps
// @prop sourceKey - the lifted key: a tap on a collapsing card over its own
//   slot asks for it again (reverse)
// @prop disclosures - [{ key, item }]: every disclosure a tap outside the card
//   may land on, the source's own included; a tap there goes through
//   `requested` like a tap on the disclosure itself (goo.ts catcherTap)
// @signal requested(key) - a tap on an exposed disclosure, or "" for a tap
//   elsewhere: the caller sets its wanted key to it (queue, reverse, close)
// @signal dismissed - Esc or back: the caller closes
// @signal thrown - dragged away: the caller closes all of it
// @signal closed - settled back in the slot; the caller may drop the source

import QtQuick
import QtQuick.Effects
import QtQuick.Window
import "../design" as Design
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Logic
import "GridLogic.js" as Grid

Item {
    id: root

    property bool shown: false
    // what it shows, for its event ("page.open": tapped, drawn, at rest).
    property string viewed: ""
    property var opening: null
    property var frames: null
    onShownChanged: {
        opened("skipped", "cancelled")
        if (!shown) return
        frames = Logic.frameRun()
        opening = Logic.beginEvent("page.open", "interactive", { page: viewed.split(":")[0] })
    }
    Component.onDestruction: opened("skipped", "cancelled")
    function opened(outcome: string, reason: string): void {
        const run = opening, seen = frames
        opening = null
        frames = null
        if (run) run.finish(outcome, Object.assign({ reasonCode: reason, firstFrameMs: seen.first === null ? null : seen.first - run.started }, Logic.frameValues(seen)))
    }
    Connections {
        target: root.opening !== null ? root.Window.window : null
        function onFrameSwapped(): void {
            if (root.opening === null) return
            Logic.frameSeen(root.frames, Logic.eventNow(), !motion.held)
            if (motion.still && motion.position === 1) root.opened("succeeded", "")
        }
    }
    property var source: null
    property real sourceRadius: 32
    property real radius: 32
    property Item sourceItem: null
    property Item grid: null
    property var panel: null
    property real preferredWidth: 0
    property real roam: 0
    property Component content: null
    property Item backdrop: null
    property bool covered: false
    property string wanted: ""
    property string sourceKey: ""
    property var disclosures: []
    property bool bare: false
    property bool pinned: false
    property var under: null
    function scrollsAt(x: real, y: real): bool {
        return scrolls && covers(x, y) && !(loader.item.atTop && y < cardRect.y + Grid.gooHeader * cardRect.height / target.height)
    }
    property var anchor: null
    readonly property var target: loader.item ? loader.item.target : null
    readonly property Item body: loader.item ? loader.item.bodyItem : null

    readonly property bool active: loader.active
    readonly property alias sheet: motion
    function covers(x: real, y: real): bool {
        const c = cardRect
        return c !== null && x >= c.x && x < c.x + c.width && y >= c.y && y < c.y + c.height
    }
    readonly property real progress: motion.progress
    readonly property var cardRect: loader.item ? loader.item.frame.card : null
    readonly property var metrics: loader.item ? loader.item.metrics : null
    readonly property bool scrolls: loader.item !== null && loader.item.scrolls
    readonly property var ink: Design.Theme.t.glassInk

    function snapClosed(): void {
        motion.snap(0)
    }

    signal dismissed()
    signal thrown()
    signal requested(string key)

    // a tap on the catcher at (px, py), this item's coordinates.
    function route(px: real, py: real, card: var): void {
        const ds = []
        for (let i = 0; i < root.disclosures.length; i++) {
            const d = root.disclosures[i]
            if (!d.item || !d.item.visible) continue
            const r = d.item.mapToItem(root, 0, 0, d.item.width, d.item.height)
            ds.push({ key: d.key, rect: { x: r.x, y: r.y, width: r.width, height: r.height } })
        }
        const next = Grid.catcherTap(px, py, ds, card, root.wanted)
        if (next !== null) root.requested(next)
    }
    signal closed()

    Primitives.Slide {
        id: motion
        isOpen: root.shown
        tuning: Grid.gooSpring
        back: Grid.gooSpring
        travel: Grid.gooTravel
        closeFrom: 1 - Grid.gooCommit / Grid.gooTravel
        size: root.target ? root.target.height : 1
        breadth: root.target ? root.target.width : 1
        onUnmapped: root.closed()
        onCloseRequested: root.thrown()
    }

    Loader {
        id: loader
        anchors.fill: parent
        active: root.source !== null && root.panel !== null && (root.shown || motion.position !== 0 || !motion.settled)

        sourceComponent: Item {
            id: xp

            readonly property var spec: Design.Theme.t.liquidGlass
            readonly property real m: motion.position
            readonly property bool moving: !motion.still
            readonly property bool scrolls: list.contentHeight > list.height
            readonly property bool atTop: list.contentY <= 0
            readonly property alias bodyItem: body.item
            readonly property var fade: Grid.crossfade(Math.min(Math.max(m, 0), 1))
            readonly property var target: Grid.expandRect(root.anchor ?? root.source, {
                width: root.preferredWidth,
                height: list.contentHeight
            }, root.under ? Grid.stackPanel(root.panel, root.under, list.contentHeight) : root.panel)
            readonly property var frame: Grid.gooLean(Grid.gooFrame(root.source, target, root.sourceRadius, root.radius, m), motion.sway.position, -motion.stray.position,
                motion.sway.position / Math.min(motion.breadth, Logic.materialReach), motion.stray.position / Math.min(motion.size, Logic.materialReach))
            readonly property real openRadius: Math.min(root.radius, target.width / 2, target.height / 2)
            readonly property var metrics: ({ topLeft: openRadius, topRight: openRadius, bottomRight: openRadius, bottomLeft: openRadius, padding: 0, border: 0 })
            // everything this expansion can touch: both endpoints, the overshoot,
            // the shadow and the blur's taps, and as far as a finger can take it
            // while one does. the glass, the grid capture and the ink's clip all
            // size to it, so nothing reallocates per frame. none of it right of the panel
            // or below: that is off the screen.
            readonly property bool astray: !motion.stray.settled || !motion.sway.settled
            readonly property var area: {
                const r = Grid.growRect(Grid.unionRect(root.source, target), spec.spill + Grid.gooOvershoot + (astray ? root.roam : 0))
                const right = astray ? Math.min(r.x + r.width, root.width) : r.x + r.width
                const bottom = astray ? Math.min(r.y + r.height, root.height) : r.y + r.height
                return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(right - r.x), height: Math.ceil(bottom - r.y) }
            }
            readonly property real pixelRatio: Window.window ? Window.window.devicePixelRatio : 1
            function local(r) { return Qt.vector4d(r.x - area.x, r.y - area.y, r.width, r.height) }

            // what draws something of that size at 0, 0 of `inkArea` over the card.
            function onCard(w: real, h: real): matrix4x4 {
                const c = frame.card
                return Qt.matrix4x4(c.width / w, 0, 0, c.x - area.x, 0, c.height / h, 0, c.y - area.y, 0, 0, 1, 0, 0, 0, 0, 1)
            }

            // the tap-outside catcher; it and the grid's scroll lock hold
            // through the collapse. the window's mask bounds it. a tap on an
            // exposed disclosure requests it (queue, reverse); elsewhere it
            // closes; hidden tiles' actions never see it.
            MouseArea {
                anchors.fill: parent
                onClicked: function(mouse) { root.route(mouse.x, mouse.y, xp.frame.card) }
            }

            // levels 1-2 under the card, half-res. live: it re-renders only
            // when the grid's scene is dirty (the shared backdrop caps that at
            // its own ≤30Hz capture; a static desktop: nothing), so tiles under
            // a settled card keep up with what's behind them.
            ShaderEffectSource {
                id: capture
                visible: false
                sourceItem: root.grid
                hideSource: false
                live: true
                // a new crop or size must not remap the old texture.
                onSourceRectChanged: scheduleUpdate()
                onTextureSizeChanged: scheduleUpdate()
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

            // the glass: one outline, rim, shadow and local dim
            // (googlass.frag; uniforms named as there).
            ShaderEffect {
                x: xp.area.x
                y: xp.area.y
                width: xp.area.width
                height: xp.area.height

                opacity: root.bare ? Math.min(1, xp.frame.optical * 5) : 1
                readonly property size size: Qt.size(width, height)
                readonly property vector4d card: xp.local(xp.frame.card)
                readonly property real radius: xp.frame.cardRadius
                readonly property real optical: xp.frame.optical
                readonly property point origin: {
                    if (!root.backdrop) return Qt.point(0, 0)
                    // mapToItem isn't tracked: re-map as the panel slides.
                    void Logic.placementKey(root, root.backdrop)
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

            // taps on the card's own empty space stay on the card (a
            // collapsing card answers its source's disclosure: reverse).
            MouseArea {
                x: xp.frame.card.x
                y: xp.frame.card.y
                width: xp.frame.card.width
                height: xp.frame.card.height
                onClicked: function(mouse) {
                    const s = root.source
                    const px = mouse.x + x, py = mouse.y + y
                    if (!root.shown && root.sourceKey !== "" && s !== null
                        && px >= s.x && px < s.x + s.width && py >= s.y && py < s.y + s.height)
                        root.requested(root.sourceKey)
                }
            }

            // the ink, clipped to the card while it moves.
            Item {
                id: inkArea
                x: xp.area.x
                y: xp.area.y
                width: xp.area.width
                height: xp.area.height
                layer.enabled: xp.moving
                layer.effect: ShaderEffect {
                    readonly property size size: Qt.size(inkArea.width, inkArea.height)
                    readonly property vector4d card: xp.local(xp.frame.card)
                    readonly property real radius: xp.frame.cardRadius
                    fragmentShader: Qt.resolvedUrl("../primitives/shaders/goomask.frag.qsb")
                }

                // the slot's face, leaving: hidden in the grid while the card
                // carries it; static once it's faded.
                ShaderEffectSource {
                    id: face
                    width: root.source.width
                    height: root.source.height
                    visible: false
                    sourceItem: root.sourceItem
                    hideSource: true
                    live: xp.fade.from.opacity > 0
                }
                MultiEffect {
                    width: face.width
                    height: face.height
                    source: face
                    visible: root.sourceItem !== null && xp.fade.from.opacity > 0
                    opacity: xp.fade.from.opacity
                    autoPaddingEnabled: false
                    blurEnabled: true
                    blurMax: Design.Theme.t.layerBlur
                    blur: xp.fade.from.blur
                    transform: Matrix4x4 { matrix: xp.onCard(face.width, face.height) }
                }

                // the card's content, arriving.
                FocusScope {
                    id: open
                    width: xp.target.width
                    height: xp.target.height
                    opacity: xp.fade.to.opacity
                    transform: Matrix4x4 { matrix: xp.onCard(open.width, open.height) }
                    focus: true
                    // the scope stays enabled so Esc/back work mid-morph; only
                    // the rows below are gated (goo.ts contentInteractive).
                    readonly property bool interactive: Grid.contentInteractive(root.shown, xp.frame.card, xp.target, xp.fade.to.opacity)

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
                        // opacity doesn't stop input: until the card has arrived
                        // (within a px of the open rect) and faded in, and while
                        // collapsing, the rows can't be tapped.
                        enabled: parent.interactive && !root.covered
                        contentWidth: width
                        contentHeight: body.item ? body.item.implicitHeight : root.source.height
                        interactive: xp.scrolls && !root.pinned
                        boundsBehavior: Flickable.StopAtBounds
                        clip: xp.scrolls
                        layer.enabled: xp.moving
                        layer.smooth: true
                        layer.effect: MultiEffect {
                            autoPaddingEnabled: false
                            blurEnabled: xp.fade.to.blur > 0
                            blurMax: Design.Theme.t.layerBlur
                            blur: xp.fade.to.blur
                        }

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
