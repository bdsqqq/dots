// NavigationBlob.qml
// what a navigation swipe looks like: a bead of the bezel's own black, in the shape,
// shader and springs of the launcher's drop (launcher/droplet.ts), turned to the edge it
// hangs from. moved along it, its foot trails. it only draws: the caller recognises the gesture and runs the action.
//
// one rule on every edge: it is under the finger along it, from the first frame to the
// lift, and only that takes it away. it never leaves the edge: it stretches into the
// screen, ever harder (material.ts, by navigation.ts beadDepth). a glyph it has shown
// stays, bright while letting go would act, dim while not.
//
// a new contact never waits for the last one's end: that plays out where it is, on a
// second body.
//
// idle rule: every end ends; a finger held still moves nothing (Fluid.qml), and at
// rest nothing is drawn.
//
//   PanelWindow {                       // full screen, input mask empty
//       visible: blob.active
//       GlassBackdrop { id: behind; screen: ...; mapped: ... }
//       NavigationBlob { id: blob; backdrop: behind.texture }
//   }
//
// @prop backdrop - a texture provider covering what this fills (GlassBackdrop's
//   `texture`), or null (default): black throughout. it may come and go while a bead
//   is out: the glass clears from black
// @prop active - read-only: something is drawn or moving. bind the window to this
//   and not to `visible`, which a hidden parent turns off
// @prop phase - read-only: the newest bead's "idle" | "held" | "retracting". the last
//   one may still be going in: `active` counts both
// @prop hint - read-only: the glyph the newest bead shows, named for the action:
//   "workspace-up" | "workspace-down" | "column-left" | "column-right" |
//   "overview", or "" for none. it stays through the bead's end
// @fn catches(zone, x, y) - whether one is going back in there, for `begin` to catch
// @fn begin(zone, x, y) - a bead comes out of "left", "right" or "bottom" under the
//   finger that landed there. here and below x and y are px in the parent, which it
//   fills. one still held goes back in; one going back into the same edge near the
//   finger is caught where it is, and stretches on from there
// @fn follow(x, y, direction, full) - it moved. direction: "left", "right", "up",
//   "down", or null while undecided. a way with no action leaves the glyph as it was.
//   full: letting go would act
// @fn retract(quick) - the finger lifted, or it was called off: back into the edge. quick: a panel comes out there,
//   and it is gone by then, as a dismissed launcher
// @fn reset() - gone at once, e.g. as the output rotates
//   follow and retract do nothing without a finger held

import QtQuick
import QtQuick.Shapes
import "../design" as Design
import "../launcher/LauncherLogic.js" as Drops
import "FrameLogic.js" as Logic

Item {
    id: root

    // sized by its owner, to the output and before `begin`: a window has no size
    // until it maps, and the bead would start from a corner.
    visible: active

    property var backdrop: null

    readonly property bool active: one.phase !== "idle" || two.phase !== "idle"
    readonly property string phase: core.current.phase
    readonly property string hint: core.current.hint

    function catches(zone: string, x: real, y: real): bool { return core.current.near(zone, x, y) }
    function begin(zone: string, x: real, y: real): void {
        if (!["left", "right", "bottom"].includes(zone)) {
            console.warn("NavigationBlob: no zone", zone)
            return
        }
        core.current.retract(false)
        if (!core.current.near(zone, x, y)) {
            core.current = core.current === one ? two : one
            core.current.finish()
        }
        core.current.begin(zone, x, y)
    }
    function follow(x: real, y: real, direction: var, full: bool): void {
        core.current.follow(x, y, core.hintFor(core.current.zone, direction), direction, full)
    }
    function retract(quick = false): void { core.current.retract(quick) }
    // or its springs would count as running for good (design/Motion.qml).
    Component.onDestruction: reset()
    function reset(): void {
        one.finish()
        two.finish()
    }

    QtObject {
        id: core
        property Body current: one

        // "" for what isn't navigation. arrows are the action's, not the finger's: a
        // swipe up goes a workspace down.
        function hintFor(zone: string, direction: var): string {
            return ({
                "focus-window-or-workspace-down": "workspace-down",
                "focus-window-or-workspace-up": "workspace-up",
                "focus-column-right": "column-right",
                "focus-column-left": "column-left",
                "toggle-overview": "overview"
            })[Logic.navAction(zone, direction)] ?? ""
        }
    }
    Body { id: one }
    Body { id: two }

    // drawn as if hanging from the top: its x runs along the edge, its y into the
    // screen. turned about the corner of the output that puts it on `zone`.
    component Body: Item {
        id: body

        // "idle" | "held" | "retracting"
        property string phase: "idle"
        property string zone: "bottom"
        // in the output's px.
        property point landed
        property point finger
        property string hint: ""
        // it came out under a finger that had hardly moved, and shows ahead of it.
        property bool early: true
        property bool full: false
        readonly property bool told: hint !== "" && phase === "held"
        onToldChanged: {
            seat.to(told ? 1 : 0)
            mark.to(told ? 1 : 0)
        }
        onFullChanged: if (phase === "held") lit.to(full ? 1 : 0)

        x: zone === "left" ? 0 : parent.width
        y: zone === "right" ? 0 : parent.height
        rotation: zone === "left" ? -90 : zone === "right" ? 90 : 180
        transformOrigin: Item.TopLeft
        onXChanged: place()
        onYChanged: place()

        function turned(p: point): point {
            if (zone === "left") return Qt.point(y - p.y, p.x)
            if (zone === "right") return Qt.point(p.y, x - p.x)
            return Qt.point(x - p.x, y - p.y)
        }
        function near(zone: string, x: real, y: real): bool {
            return phase === "retracting" && body.zone === zone && Math.abs(turned(Qt.point(x, y)).x - along.position) <= Logic.beadSize
        }

        function begin(zone: string, x: real, y: real): void {
            const caught = phase !== "idle"
            body.zone = zone
            landed = finger = Qt.point(x, y)
            hint = ""
            full = false
            early = true
            phase = "held"
            lit.to(0)
            if (!caught) {
                along.snap(turned(finger).x)
                foot.snap(turned(finger).x)
            }
            ahead = 0
            // the room its last glyph left goes with this pull, or it would sink under the finger.
            if (caught) seat.to(seat.position, null, 0)
            if (caught) ahead = Math.max(Logic.beadTravel(depth.position) - travel, 0)
            depth.grab("finger", null, Logic.beadDepth(travel))
            along.grab("finger", null, turned(finger).x)
            place()
        }
        function follow(x: real, y: real, hint: string, direction: var, full: bool): void {
            if (phase !== "held") return
            // as the launcher's: one that starts past the slop has no preview.
            if (finger === landed && !ahead && Math.max(Math.abs(x - landed.x), Math.abs(y - landed.y)) >= Logic.edgeSlop) early = false
            finger = Qt.point(x, y)
            if (direction && hint) body.hint = hint
            body.full = full
            place()
        }
        // how far it had been pulled already when this finger caught it.
        property real ahead: 0
        // how far the finger has pulled it.
        readonly property real travel: {
            const deep = turned(finger).y
            return (early && deep < 40 ? Logic.previewDepth(deep) : deep) + ahead
        }
        function place(): void {
            if (phase !== "held") return
            depth.drag("finger", Logic.beadDepth(travel))
            const x = turned(finger).x
            along.drag("finger", x)
            if (foot.target !== x) foot.to(x)
        }
        function retract(quick: bool): void {
            if (phase !== "held") return
            phase = "retracting"
            depth.to(0, quick ? Drops.dropExit : null)
            seat.to(0, quick ? Drops.dropExit : null)
            along.to(along.position)
        }
        // the last px are too few to see.
        function home(): void { if (phase === "retracting" && (depth.position < 0.5 || depth.settled) && (seat.position < 0.01 || seat.settled)) finish() }
        function finish(): void {
            phase = "idle"
            full = false
            hint = ""
            for (const f of [depth, along, foot, seat, mark, lit]) f.snap(0)
        }

        // how deep it is, px.
        Fluid {
            id: depth
            onPositionChanged: body.home()
            onRested: body.home()
        }
        Fluid { id: along }
        // on the bezel, after the finger: the launcher's `anchor`.
        Fluid { id: foot }
        // 1: it makes room for its glyph.
        Fluid {
            id: seat
            tuning: Design.Theme.t.layerEnter
            onPositionChanged: body.home()
            onRested: body.home()
        }
        // the glyph, and whether letting go acts.
        Fluid { id: mark; tuning: Design.Theme.t.layerEnter }
        Fluid { id: lit; tuning: Design.Theme.t.layerEnter }

        // its body on the output; in a corner the flare runs off it.
        readonly property real margin: 60
        function within(x: real, most: real): real { return Math.max(Math.min(x, most - margin), margin) }
        readonly property real at: within(along.position, zone === "bottom" ? parent.width : parent.height)
        // a lag is a pull like any other: it stretches the bead by the one rule (material.ts).
        readonly property real lean: Logic.stretchOf(along.position - foot.position, Logic.beadSize)
        // launcher/droplet.ts Drop, and beadShape's. `mark`: the middle of what shows.
        readonly property var drop: {
            if (phase === "idle") return null
            const s = Logic.beadShape(Math.max(depth.position, 0), seat.position)
            const d = Drops.dropTall(s.tip, at)
            return Object.assign(d, s, { lean: lean, mark: Math.max(s.tip / 2, d.y) })
        }

        // 0 black, 1 glass.
        Fluid { id: seen; tuning: Design.Theme.t.layerEnter }
        readonly property bool sees: root.backdrop !== null && drop !== null
        onSeesChanged: {
            seen.snap(0)
            if (sees) seen.to(1)
        }

        // the glass maps itself onto its backdrop by position only, and this is turned:
        // so its part of the backdrop is, too. of one size, or its texture would be a new
        // one every frame.
        Loader {
            id: behind
            active: body.sees
            visible: false
            sourceComponent: Item {
                width: view.width
                height: view.height
                // no fragment shader: `source` as it is.
                ShaderEffect {
                    readonly property var source: root.backdrop
                    readonly property point origin: body.turned(Qt.point(0, 0))
                    x: origin.x - view.x
                    y: origin.y - view.y
                    width: body.parent.width
                    height: body.parent.height
                    rotation: -body.rotation
                    transformOrigin: Item.TopLeft
                }
            }
        }
        ShaderEffectSource {
            id: view
            visible: false
            x: body.drop ? Math.round(body.drop.x - width / 2) : 0
            y: body.drop ? Math.max(Math.round(body.drop.y - height + 90), 0) : 0
            width: 360
            height: 260
            sourceItem: behind.item
        }

        LiquidGlass {
            readonly property var drop: body.drop ?? { root: 0, x: 0, y: 0, r: 0, neck: -1, tear: 1, foot: 0, shoulder: 0, lean: 0, tip: 0, fade: 0 }
            // the smooth minimums' most, and the tail's: that is all on one side, and there up to twice the lean.
            readonly property real room: drop.r + drop.foot + 2 + Math.abs(drop.lean)
            readonly property real start: Math.floor(Math.min(drop.root, drop.x) - drop.lean - room)
            // the black is the bezel's, running into it: whole at the edge, gone at its far side.
            readonly property real clear: 1 - 0.9 * Math.min(Math.max(seen.position, 0), 1)

            visible: body.drop !== null
            x: start
            width: Math.ceil(Math.max(drop.root, drop.x) - drop.lean + room) - start
            // where the neck joins the drop it swells it.
            height: Math.max(Math.ceil(drop.tip + drop.shoulder / 4 + 2), 1)
            backdrop: behind.item ? view : null
            // the same hairline as the launcher's drop, even over black. turned, the light
            // would come from elsewhere on each edge: it is as bright all around.
            spec: Object.assign({}, Design.Theme.t.liquidGlass, { spill: 0, shadow: 0, edgeLight: 0, rimLit: 0.35, rimQuiet: 0.35, rimDamp: 0.35, glare: 0 })
            tint: ({ attached: { top: Math.max(drop.fade, 24) }, startVeil: 1, endVeil: clear })
            // the shader draws nothing without a shape: one far off the output, whose size
            // is the bead's for the bevel's.
            shapes: [{ x: -9999, y: -9999, width: 98, height: 98, metrics: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 } }]
            pour: ({ drop: drop, x: -start, y: 0 })
        }

        Sign {
            shown: Math.min(Math.max(mark.position, 0), 1) * (0.5 + 0.5 * Math.min(Math.max(lit.position, 0), 1))
            name: body.hint
            // it rides the layer it is on: the middle of one drawn out moves by half of that.
            x: body.at - (body.drop ? body.drop.lean * Drops.dropLay(body.drop.mark, body.drop) / 2 : 0) - width / 2
            y: (body.drop?.mark ?? 0) - height / 2
            rotation: -body.rotation
            // going in, the bead closes on it.
            scale: Math.min(0.6 + 0.4 * mark.position, Math.min(body.drop?.mark ?? 0, (body.drop?.tip ?? 0) - (body.drop?.mark ?? 0)) / 13)
        }
    }

    component Line: ShapePath {
        fillColor: "transparent"
        strokeWidth: 1.75
        capStyle: ShapePath.RoundCap
        joinStyle: ShapePath.RoundJoin
    }

    // drawn here: symbols/names.ts has none of these.
    component Sign: Item {
        id: glyph

        property string name: ""
        property real shown: 1
        readonly property color ink: Design.Theme.t.bezelForeground
        opacity: shown
        // as one, or a stroke's overlaps would show.
        layer.enabled: visible && shown < 1
        layer.smooth: true
        layer.textureSize: Qt.size(96, 96)
        readonly property bool workspace: name.startsWith("workspace")
        readonly property bool column: name.startsWith("column")
        // where it goes is filled in, on the side the arrow points to.
        readonly property string lines: workspace ? "M3.5 3.5h9a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z M19 5.5v13 M16 15.5l3 3l3-3"
            : column ? "M4.5 2.5h5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z M5.5 19h13 M15.5 16l3 3l-3 3"
            : name === "overview" ? "M4.5 3.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z M14.5 3.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z M4.5 13.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z M14.5 13.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"
            : ""
        readonly property string solid: workspace ? "M3.5 13.5h9a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"
            : column ? "M14.5 2.5h5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"
            : ""

        width: 24
        height: 24
        visible: name !== "" && shown > 0

        Shape {
            anchors.fill: parent
            // antialiased in the shader, as symbols/SymbolLayer.qml.
            preferredRendererType: Shape.CurveRenderer
            transform: Scale {
                origin { x: 12; y: 12 }
                xScale: glyph.name === "column-left" ? -1 : 1
                yScale: glyph.name === "workspace-up" ? -1 : 1
            }
            // clear glass can have a white window behind it.
            Line { strokeWidth: 4.5; strokeColor: "#59000000"; PathSvg { path: glyph.lines } }
            Line { strokeWidth: 4.5; strokeColor: "#59000000"; PathSvg { path: glyph.solid } }
            Line { strokeColor: glyph.ink; PathSvg { path: glyph.lines } }
            Line { strokeColor: glyph.ink; fillColor: glyph.ink; PathSvg { path: glyph.solid } }
        }
    }
}
