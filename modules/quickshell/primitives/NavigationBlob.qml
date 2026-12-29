// NavigationBlob.qml
// what a navigation swipe looks like: the launcher's drop (launcher/droplet.ts),
// in the same field, shader and springs, turned to the edge it hangs from. it only
// draws: the caller recognises the gesture, runs the action and says which of the
// ends it gets.
//
// one rule, the launcher's, on every edge, from the first frame to the lift. along
// the edge the bead's middle is the finger's, as far as it fits on the output. into
// the screen it is the drop of that finger while undecided; decided, that of one
// `navLead` px further in (navigation.ts), where its glyph is: a fingertip covers all
// of a drop. past where the launcher's tears off its middle stays there.
//
// it tears off as deep as the launcher's, and wherever letting go would act. off its
// neck it shows the glyph only while it would. a new contact never waits for the last
// one's end: that plays out where it is, on a second body.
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
// @prop resisted - the direction is known to lead nowhere: the bead stays on its neck,
//   and gives ever less (navigation.ts navGive). may change with every `follow`; leave it
//   be from the lift to the end
// @prop active - read-only: something is drawn or moving. bind the window to this
//   and not to `visible`, which a hidden parent turns off
// @prop phase - read-only: the newest bead's "idle" | "held" | "popping" |
//   "retracting" | "bumping". the last one may still be playing out: `active` counts
//   both
// @prop hint - read-only: the glyph the newest bead shows, named for the action:
//   "workspace-up" | "workspace-down" | "column-left" | "column-right" |
//   "overview", or "" for none. it stays through the bead's end
// @fn begin(zone, x, y) - a bead comes out of "left", "right" or "bottom" under the
//   finger that landed there. here and below x and y are px in the parent, which it
//   fills. one still held goes back in; one going back into the same edge near the
//   finger is caught where it is
// @fn follow(x, y, direction, full) - it moved. direction: "left", "right", "up",
//   "down", or null while undecided, which leaves the glyph as it was. full: letting
//   go would act
// @fn pop() - the action happened: the bead bursts and is gone in ~0.2s, torn off
//   first if it still hung. a resisted one bumps instead
// @fn bump() - it led nowhere: the bead knocks the way it was going, and goes back
// @fn retract(quick) - called off: back into the edge. quick: a panel comes out there,
//   and it is gone by then, as a dismissed launcher
// @fn reset() - gone at once, e.g. as the output rotates
//   follow and the ends do nothing without a finger held, so an action that
//   fires mid-swipe may pop() and leave the lift's retract() in

import QtQuick
import QtQuick.Shapes
import "../design" as Design
import "../launcher/LauncherLogic.js" as Drops
import "FrameLogic.js" as Logic

Item {
    id: root

    anchors.fill: parent
    visible: active

    property var backdrop: null
    property bool resisted: false
    onResistedChanged: core.current.grab()

    readonly property bool active: one.phase !== "idle" || two.phase !== "idle"
    readonly property string phase: core.current.phase
    readonly property string hint: core.current.hint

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
    function pop(): void { core.current.pop() }
    function bump(): void { core.current.bump() }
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

        // "idle" | "held" | "popping" | "retracting" | "bumping"
        property string phase: "idle"
        property string zone: "bottom"
        // in the output's px: it may get its size only once the window maps.
        property point landed
        property point finger
        property string hint: ""
        property bool inward: false
        // it came out under a finger that had hardly moved, and shows ahead of it.
        property bool early: true
        property bool full: false
        // off its neck, or on the way there.
        property bool torn: false
        onTornChanged: snapped.to(torn ? 1 : 0, torn ? Design.Theme.t.fluidDroplet : null)
        readonly property bool told: hint !== "" && (phase === "held" || phase === "popping")
        onToldChanged: if (!leaving) lead.to(told ? 1 : 0)
        readonly property bool marked: told && (full || !torn)
        onMarkedChanged: mark.to(marked ? 1 : 0)
        function tear(): void {
            if (phase === "held") torn = !root.resisted && Logic.navTorn(torn, told ? turned(finger).y + Logic.navLead : shown, full)
            else if (leaving && torn) torn = Logic.navTorn(true, deep, false)
        }
        readonly property bool leaving: phase === "retracting" || phase === "bumping"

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
        function ease(t: real): real {
            const u = Math.min(Math.max(t, 0), 1)
            return u * u * (3 - 2 * u)
        }
        function near(zone: string, x: real, y: real): bool {
            return phase === "retracting" && body.zone === zone && Math.hypot(x - finger.x, y - finger.y) <= 96
        }

        function begin(zone: string, x: real, y: real): void {
            const caught = phase !== "idle", was = depth.position + further * lead.position
            body.zone = zone
            landed = finger = Qt.point(x, y)
            hint = ""
            full = false
            early = true
            phase = "held"
            if (!caught) {
                along.snap(turned(finger).x)
                foot.snap(along.position)
            } else depth.position = was - further * lead.position
            grab()
        }
        function follow(x: real, y: real, hint: string, direction: var, full: bool): void {
            if (phase !== "held") return
            // as the launcher's: one that starts past the slop has no preview.
            if (finger === landed && Math.max(Math.abs(x - landed.x), Math.abs(y - landed.y)) >= Logic.edgeSlop) early = false
            finger = Qt.point(x, y)
            if (direction) {
                body.hint = hint
                inward = zone === "bottom" ? direction === "up" : direction === "right"
            }
            body.full = full
            place()
        }
        // where the finger has it. what a turn changes at once is caught up on, as the
        // launcher's drop catches up as it comes out.
        readonly property real shown: {
            const deep = turned(finger).y
            return early && deep < 40 ? Logic.previewDepth(deep) : deep
        }
        // decided, the glyph is as far from the finger wherever that is.
        readonly property real further: Logic.navLead - (shown - turned(finger).y)
        // not bindings: `resisted` may change them after its own handler has run.
        function wantedDepth(): real { return root.resisted ? Logic.navGive(shown) : shown }
        function wantedAlong(): real {
            const from = turned(landed).x, x = turned(finger).x
            return root.resisted ? from + Logic.navGive(x - from) : x
        }
        function grab(): void {
            if (phase !== "held") return
            depth.grab("finger", null, wantedDepth())
            along.grab("finger", null, wantedAlong())
            place()
        }
        function place(): void {
            if (phase !== "held") return
            tear()
            depth.drag("finger", wantedDepth())
            const x = wantedAlong()
            along.drag("finger", x)
            if (foot.target !== x) foot.to(x)
        }
        function pop(): void {
            if (phase !== "held") return
            if (root.resisted) {
                bump()
                return
            }
            phase = "popping"
            torn = true
            burst.to(1)
        }
        function retract(quick: bool): void { leave("retracting", quick ? Drops.dropExit : null, 0) }
        function bump(): void { leave("bumping", null, 900) }
        // px/s the way it was going, against nothing.
        function leave(how: string, tuning: var, knock: real): void {
            if (phase !== "held") return
            const way = Math.sign(turned(finger).x - turned(landed).x)
            // one spring takes it home, from where it is.
            const ahead = further * lead.position
            lead.snap(0)
            depth.position += ahead
            phase = how
            // the further in, the harder it is pulled back at once.
            depth.to(0, tuning, inward && knock ? Math.max(knock, 0.6 * depth.tuning.omega * depth.position) : 0)
            along.to(along.position, tuning, inward ? 0 : way * knock)
        }
        // the last px are too few to see.
        function home(): void { if (leaving && depth.target === 0 && (depth.position + further * lead.position < 0.5 || depth.settled && lead.settled)) finish() }
        function finish(): void {
            phase = "idle"
            torn = false
            full = false
            hint = ""
            for (const f of [depth, along, foot, snapped, lead, mark, burst]) f.snap(0)
        }

        // the launcher's `position`, in px.
        Fluid {
            id: depth
            onPositionChanged: if (body.leaving) {
                body.tear()
                body.home()
            }
            onRested: body.home()
        }
        Fluid { id: along }
        // the neck's foot on the bezel, trailing the finger.
        Fluid { id: foot }
        // 0 on its neck, 1 off it.
        Fluid { id: snapped }
        // 0 the finger's own drop, 1 that of one further in.
        Fluid {
            id: lead
            tuning: Design.Theme.t.layerEnter
            onPositionChanged: body.home()
            onRested: body.home()
        }
        // the glyph.
        Fluid { id: mark; tuning: Design.Theme.t.layerEnter }
        // 0 whole, 1 popped. what is left past .9 is too small to see.
        Fluid { id: burst; onPositionChanged: if (body.phase === "popping" && position > 0.9) body.finish() }

        // all of it on the output, also as it bursts.
        readonly property real margin: 60
        function within(x: real, most: real): real { return Math.max(Math.min(x, most - margin), margin) }
        readonly property real at: within(along.position, zone === "bottom" ? parent.width : parent.height)
        // droplet.ts `d`. off its neck the bezel doesn't cut it.
        readonly property real deep: {
            const d = Math.min(Math.max(depth.position + further * lead.position, 0), (zone === "bottom" ? parent.height : parent.width) - margin)
            return d + Math.max(margin - d, 0) * snapped.progress
        }
        // launcher/droplet.ts Drop.
        readonly property var drop: {
            if (phase === "idle") return null
            const blob = Drops.dropBlob(deep)
            const swell = burst.position < 0.3 ? 1 + 0.14 * ease(burst.position / 0.3) : 1.14 * (1 - ease((burst.position - 0.3) / 0.6))
            return Drops.dropShape(deep, snapped.progress, foot.position, at, blob.y + (deep - blob.y) * snapped.progress, blob.r * swell)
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
            readonly property var drop: body.drop ?? { root: 0, x: 0, y: 0, r: 0, neck: -1, tear: 1, foot: 0, shoulder: 0 }
            // the smooth minimums' most.
            readonly property real room: drop.r + drop.foot + 2
            readonly property real start: Math.floor(Math.min(drop.root, drop.x) - room)
            readonly property var fade: Drops.dropFade(body.deep, snapped.progress, seen.position, drop.y - drop.r, 2 * drop.r)

            visible: body.drop !== null
            x: start
            width: Math.ceil(Math.max(drop.root, drop.x) + room) - start
            height: Math.max(Math.ceil(drop.y + drop.r + drop.shoulder / 4 + 2), 1)
            backdrop: behind.item ? view : null
            // the same hairline as the launcher's drop, even over black. turned, the light
            // would come from elsewhere on each edge: it is as bright all around.
            spec: Object.assign({}, Design.Theme.t.liquidGlass, { spill: 0, shadow: 0, edgeLight: 0, rimLit: 0.35, rimQuiet: 0.35, rimDamp: 0.35, glare: 0 })
            // a neck longer than the launcher's is black all along.
            readonly property real longer: Math.max(body.deep - 100, 0) * (1 - snapped.progress)
            tint: ({ attached: { top: fade.length }, overscan: fade.from + longer, startVeil: 1, endVeil: fade.end })
            // the shader draws nothing without a shape: one far off the output, whose size
            // is the bead's for the bevel's.
            shapes: [{ x: -9999, y: -9999, width: 98, height: 98, metrics: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 } }]
            pour: ({ drop: drop, x: -start, y: 0 })
        }

        Sign {
            shown: body.ease(mark.progress) * (1 - body.ease(burst.position / 0.45))
            name: body.hint
            x: body.at - width / 2
            y: body.deep - height / 2
            rotation: -body.rotation
            scale: 0.6 + 0.4 * shown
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
            Line { strokeColor: glyph.ink; PathSvg { path: glyph.lines } }
            Line { strokeColor: glyph.ink; fillColor: glyph.ink; PathSvg { path: glyph.solid } }
        }
    }
}
