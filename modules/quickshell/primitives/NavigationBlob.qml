// NavigationBlob.qml
// what a navigation swipe looks like: a bead that comes out of the bezel under
// the finger on a thick neck, snaps off it once letting go would act, and pops
// once the action is confirmed. where there is nowhere to go it won't come off:
// it drags, and bumps back. it only draws: the caller recognises the gesture,
// runs the action and says which of the ends it gets.
//
// it stands in for what a finger can't move itself: workspaces, columns and the
// overview. a panel follows its finger and needs no stand-in, so there is no bead
// for the notification center, nor before a direction is decided, when the finger
// may still be pulling one.
//
// it is the launcher's drop (launcher/droplet.ts), at its size, in the same field
// and shader (LiquidGlass.qml `pour`), turned to the edge it hangs from: black
// where it leaves the bezel, glass at its far side. one number shapes it, the depth
// `d` a finger pulling the launcher would have.
//
// a held bead is where the finger puts it, with no spring between. springs only
// take up what isn't the finger's: the way out of the edge, the snap, and the
// difference when the direction changes. along the edge it goes with the finger. into
// the screen it does up to where the launcher's drop tears off, then ever less: it
// stays by its edge however deep the finger is.
//
// the bead carries a glyph of what navigation.ts navAction gives for the direction,
// and leads the finger, or the fingertip would cover it. a finger that catches up
// has it step aside, never off the output.
//
// a new contact never waits for the last one's end: that plays out where it is,
// on a second body, while the new bead comes out. only a bead still going back
// into the edge near the finger is caught where it is, as the launcher's: a
// contact that turns away from navigation and back keeps its bead.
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
// @prop resisted - the direction is known to lead nowhere. the bead stays on its neck
//   whatever the progress, and follows ever less. may change with every `follow`;
//   leave it be from the lift to the end
// @prop active - read-only: something is drawn or moving. bind the window to this
//   and not to `visible`, which a hidden parent turns off
// @prop phase - read-only: the newest bead's "idle" | "held" | "popping" |
//   "retracting" | "bumping". "idle" too under a finger that has none. the last one
//   may still be playing out: `active` counts both
// @prop hint - read-only: the glyph the newest bead shows, named for the action:
//   "workspace-up" | "workspace-down" | "column-left" | "column-right" |
//   "overview", or "" for none. it stays through the bead's end
// @fn begin(zone, x, y) - a finger landed on "left", "right" or "bottom", or
//   turned there, however deep, from pulling a panel. the neck's foot trails from
//   it. draws nothing yet. here and below x and y are px in the parent, which it
//   fills. a bead still held retracts
// @fn follow(x, y, direction, progress) - it moved. direction: "left", "right",
//   "up", "down", or null while undecided. progress: 0..1 of the way to the
//   action: the bead is off its neck at 1, and only there. that says letting go
//   would act; only pop() says it did. it may change direction as often as the
//   finger does: the first that navigates brings the bead out, the next only
//   change its glyph. null is a wobble: it keeps the bead and its glyph, on its neck.
//   a direction that doesn't navigate sends it back into the edge
// @fn pop() - the action happened: the bead bursts and is gone in ~0.2s, torn off
//   first if it still hung. a resisted one bumps instead
// @fn bump() - it led nowhere, known before or only now: the bead knocks the way it
//   was going and is back in the edge in ~0.3s
// @fn retract() - called off: back along the neck into the edge. one that had
//   snapped off is taken back by it on the way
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
    onResistedChanged: if (core.zone !== "") core.current.resist(resisted)

    readonly property bool active: one.phase !== "idle" || two.phase !== "idle"
    readonly property string phase: core.current.phase
    readonly property string hint: core.current.hint

    function begin(zone: string, x: real, y: real): void {
        if (!["left", "right", "bottom"].includes(zone)) {
            console.warn("NavigationBlob: no zone", zone)
            return
        }
        core.current.retract()
        core.zone = zone
        core.landed = Qt.point(x, y)
    }
    function follow(x: real, y: real, direction: var, progress: real): void {
        if (core.zone === "") return
        const hint = core.hintFor(direction)
        if (core.current.phase !== "held") {
            if (hint === "") return
            if (!core.current.caught(core.zone, x, y)) {
                core.current = core.current === one ? two : one
                core.current.begin(core.zone, core.landed)
            }
        } else if (hint === "" && direction) {
            core.current.hint = ""
            core.current.retract()
            return
        }
        core.current.follow(x, y, direction, progress, hint)
    }
    function pop(): void {
        core.zone = ""
        core.current.pop()
    }
    function bump(): void {
        core.zone = ""
        core.current.bump()
    }
    function retract(): void {
        core.zone = ""
        core.current.retract()
    }
    function reset(): void {
        core.zone = ""
        one.finish()
        two.finish()
    }

    QtObject {
        id: core
        property Body current: one
        // the contact, with or without a bead. no zone: no finger.
        property string zone: ""
        property point landed

        // "" for what isn't navigation. arrows are the action's, not the finger's: a
        // swipe up goes a workspace down.
        function hintFor(direction: var): string {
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
        property real progress: 0
        property string hint: ""
        // the last one that was decided.
        property string direction: ""
        property bool resisted: false
        // which way it steps out from under the finger, along its x.
        property int side: 1
        // off its neck, or on the way there.
        property bool torn: false
        // how far out it was as it was let go; 0, it never was.
        property real leftAt: 0

        x: zone === "left" ? 0 : parent.width
        y: zone === "right" ? 0 : parent.height
        rotation: zone === "left" ? -90 : zone === "right" ? 90 : 180
        transformOrigin: Item.TopLeft

        function turned(p: point): point {
            if (zone === "left") return Qt.point(y - p.y, p.x)
            if (zone === "right") return Qt.point(p.y, x - p.x)
            return Qt.point(x - p.x, y - p.y)
        }
        function ease(t: real): real {
            const u = Math.min(Math.max(t, 0), 1)
            return u * u * (3 - 2 * u)
        }

        function begin(zone: string, landed: point): void {
            finish()
            body.zone = zone
            body.landed = finger = landed
            resisted = root.resisted
            phase = "held"
            // the first frame has room for the glyph, clear of the finger: only the last
            // few px are still to come. out from beside a deep finger, all of the neck.
            out.snap(1)
            late.snap(turned(landed).y > 90 ? 60 - depth : -10)
            late.to(0, Design.Theme.t.fluidTrack)
        }
        // on its way back in, near a finger that wants it again: it turns around.
        function caught(zone: string, x: real, y: real): bool {
            if (phase !== "retracting" && phase !== "bumping" || body.zone !== zone) return false
            const along = zone === "bottom" ? "x" : "y"
            const to = Qt.point(x, y)
            const moved = to[along] - finger[along]
            if (Math.hypot(to.x - finger.x, to.y - finger.y) > 96) return false
            const was = at, deep = depth
            // the foot comes along, or the neck would jump.
            landed = zone === "bottom" ? Qt.point(landed.x + moved, landed.y) : Qt.point(landed.x, landed.y + moved)
            finger = to
            resisted = root.resisted
            aside.snap(was - place)
            aside.to(0)
            // its progress starts over too: what `follow` makes of that is a turn.
            body.direction = "caught"
            late.snap(late.position + knock.position / 2 + deep - depth)
            late.to(0)
            phase = "held"
            knock.snap(0)
            out.to(1)
            return true
        }
        function follow(x: real, y: real, direction: var, progress: real, hint: string): void {
            const deep = depth, was = place
            const first = body.direction === "", turns = direction && body.direction !== direction
            finger = Qt.point(x, y)
            // undecided, letting go does nothing: back on its neck, but where it was.
            if (direction) {
                body.progress = Math.min(Math.max(progress || 0, 0), 1)
                body.direction = direction
                body.hint = hint
            }
            const steps = clearer(turns ? ahead() : side)
            const swaps = steps !== side
            side = steps
            // the next direction's progress starts over; the bead goes there from where it is.
            if (!first && (turns || swaps && aloof > 0)) settle(deep, was)
            tear(direction && body.progress === 1 && !resisted)
        }
        function resist(on: bool): void {
            if (phase !== "held" || resisted === on) return
            const deep = depth, was = place
            resisted = on
            if (direction) side = clearer(ahead())
            settle(deep, was)
            tear(!on && torn)
        }
        // what jumped is caught up on.
        function settle(deep: real, was: real): void {
            late.snap(late.position + deep - depth)
            late.to(0)
            aside.snap(aside.position + was - place)
            aside.to(0)
        }
        // the way the finger goes, along x; 0, it goes inward.
        readonly property int heading: direction === ({ left: "up", right: "down", bottom: "left" })[zone] ? 1
            : direction === ({ left: "down", right: "up", bottom: "right" })[zone] ? -1 : 0
        // a finger going inward has its hand on the near side of the output. one that is
        // resisted leaves the bead behind, so that is where it is clear of it.
        function ahead(): int {
            return heading === 0 ? turned(landed).x < span / 2 ? 1 : -1 : resisted ? -heading : heading
        }
        // that side, unless the end of the edge would push it back to the finger there.
        function clearer(side: int): int {
            const off = side => Math.abs(within(beside(side, 1)) - turned(finger).x)
            return off(side) > 63.9 || off(side) >= off(-side) ? side : -side
        }
        function beside(side: int, aloof: real): real {
            return base + side * (64 + Math.max(side * (turned(finger).x - base), 0)) * aloof
        }
        function within(x: real): real {
            return Math.min(Math.max(x, margin), span - margin)
        }
        function tear(off: bool): void {
            if (torn === off) return
            torn = off
            // taken back it doesn't rebound, or the neck would part again.
            snapped.to(off ? 1 : 0, off ? null : Design.Theme.t.fluidTrack)
        }
        function pop(): void {
            if (phase !== "held") return
            if (resisted) {
                bump()
                return
            }
            phase = "popping"
            tear(true)
            burst.to(1)
        }
        function retract(): void {
            if (!leave("retracting")) return
            out.to(0)
        }
        // ~12px on, against nothing, and as that comes back, home.
        function bump(): void {
            if (!leave("bumping")) return
            knock.to(0, null, 1000)
        }
        function home(): void {
            if (phase === "bumping" && out.target !== 0) out.to(0, Logic.spring(0.24, 0))
        }
        function leave(how: string): bool {
            if (phase !== "held") return false
            // one caught on its way in is still leaning back: it goes on from there.
            leftAt = out.position / Math.max(lean, 0.01)
            phase = how
            tear(false)
            return true
        }
        readonly property bool leaving: phase === "retracting" || phase === "bumping"
        function finish(): void {
            phase = "idle"
            out.snap(0)
            late.snap(0)
            aside.snap(0)
            knock.snap(0)
            snapped.snap(0)
            burst.snap(0)
            torn = false
            leftAt = 0
            progress = 0
            direction = ""
            hint = ""
            resisted = false
        }

        // 0 behind the bezel, 1 where the finger has it.
        Fluid {
            id: out
            tuning: body.phase === "held" ? Design.Theme.t.fluidTrack : Design.Theme.t.fluidSurface
            // one caught and let go at once may still be on its way out.
            readonly property bool returning: body.leaving && target === 0
            onPositionChanged: if (returning && position * body.depth < 1) body.finish()
            onRested: if (returning) body.finish()
        }
        // what a change of direction leaves to catch up on, px: in depth, and along the edge.
        Fluid { id: late; tuning: Design.Theme.t.layerEnter }
        Fluid { id: aside; tuning: Design.Theme.t.layerEnter }
        // a bump, px the way it was going.
        Fluid {
            id: knock
            tuning: Logic.spring(0.2, 0)
            onPositionChanged: if (velocity < 0 && position < 7) body.home()
            onRested: body.home()
        }
        // 0 on its neck, 1 off it. it overshoots: the bead leaps, and settles.
        Fluid { id: snapped; tuning: Logic.spring(0.22, 0.5) }
        // 0 whole, 1 popped. what is left past .9 is too small to see.
        Fluid { id: burst; onPositionChanged: if (body.phase === "popping" && position > 0.9) body.finish() }

        // droplet.ts `d`, as the finger has it: a bulge with room for a glyph, and at
        // `progress` 1 where the launcher's drop tears off. it is as far ahead of the
        // finger wherever that is, so from the edge and not from where it landed. past
        // the tear it gives ever less, never 28px: a finger that turned out of a panel's
        // pull is deep already.
        readonly property real depth: {
            const from = turned(landed).y, moved = turned(finger).y - from
            // a pull inward brings most of the way itself.
            const lead = (heading === 0 && direction !== "" ? 14 : 46) * progress
            const d = 50 + from + (resisted ? drag(moved, 36) + 0.35 * lead : moved + lead)
            return Logic.resist(d, 0, 100, 28)
        }
        function drag(moved: real, most: real): real {
            return Math.sign(moved) * Logic.rubberband(Math.abs(moved), most)
        }
        // along the edge: the finger's own, or what is left of it.
        readonly property real base: {
            const from = turned(landed).x, x = turned(finger).x
            return resisted ? from + drag(x - from, 56) : x
        }
        // 0..1 out from under the finger, as that nears the glyph. a resisted one may have to
        // pass it, and a deep finger is sooner in its way.
        readonly property real aloof: {
            const blob = Drops.dropBlob(depth)
            return ease(((resisted ? 48 + 12 * ease((turned(finger).y - 30) / 40) : 43) - Math.max(blob.y, (blob.y + blob.r) / 2) + turned(finger).y) / 32)
        }
        readonly property real place: beside(side, aloof)
        readonly property real span: zone === "bottom" ? parent.width : parent.height
        // all of it on the output, in a corner too, and as it bursts at the top of its leap:
        // (51 + 3 * 1.17) * 1.14, of `drop`.
        readonly property real margin: Math.min(63, span / 2)
        readonly property real at: within(place + aside.position + heading * knock.position)
        // the deepest that keeps all of it on the output, its leap too.
        readonly property real deepest: Math.max((zone === "bottom" ? parent.height : parent.width) - 73, 100)

        // going back, the foot stays and the bead returns to it: 0 it is there.
        readonly property real lean: leftAt > 0 ? Math.min(out.position / leftAt, 1) : 1

        // launcher/droplet.ts Drop.
        readonly property var drop: {
            if (phase === "idle") return null
            // the neck's foot trails the finger, ever further behind but never by 72px.
            const trail = drag(base - turned(landed).x, 72)
            const root = at - trail

            const d = Math.min(Math.max((depth + late.position + knock.position / 2) * out.position, 0), deepest)
            const blob = Drops.dropBlob(d)
            const swell = burst.position < 0.3 ? 1 + 0.14 * ease(burst.position / 0.3) : 1.14 * (1 - ease((burst.position - 0.3) / 0.6))
            // off the neck it leaps ahead, and what the neck held gathers in it.
            const off = Math.max(snapped.position, 0) * Math.min(out.position, 1)
            return Drops.dropShape(d, off, root, root + trail * lean, blob.y + 16 * off, (blob.r + 3 * off) * swell)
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
            x: body.drop ? Math.round((body.drop.root + body.drop.x - width) / 2) : 0
            width: 360
            height: 260
            sourceItem: behind.item
        }

        LiquidGlass {
            readonly property var drop: body.drop ?? { root: 0, x: 0, y: 0, r: 0, neck: -1, tear: 1, foot: 0, shoulder: 0 }
            // the smooth minimums' most.
            readonly property real room: drop.r + drop.foot + 2
            readonly property real start: Math.floor(Math.min(drop.root, drop.x) - room)

            visible: body.drop !== null
            x: start
            width: Math.ceil(Math.max(drop.root, drop.x) + room) - start
            height: Math.max(Math.ceil(drop.y + drop.r + drop.shoulder / 4 + 2), 1)
            backdrop: behind.item ? view : null
            // the same hairline as the launcher's drop, even over black. turned, the light
            // would come from elsewhere on each edge: it is as bright all around.
            spec: Object.assign({}, Design.Theme.t.liquidGlass, { spill: 0, shadow: 0, edgeLight: 0, rimLit: 0.35, rimQuiet: 0.35, rimDamp: 0.35, glare: 0 })
            // across the bead, black to glass: the bezel's side and the neck stay black, and
            // enough of it is left under the glyph for that to read over white. what has
            // barely left the bezel is as black.
            readonly property real clear: seen.progress * body.ease((drop.y + drop.r - 60) / 50)
            tint: ({ from: [0, (drop.y - drop.r) / height], to: [0, (drop.y + 0.76 * drop.r) / height], startVeil: 1, endVeil: 1 - 0.9 * clear })
            // the shader draws nothing without a shape: one far off the output, whose size
            // is the bead's for the bevel's.
            shapes: [{ x: -9999, y: -9999, width: 98, height: 98, metrics: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 } }]
            pour: ({ drop: drop, x: -start, y: 0 })
        }

        // in the middle of what shows: the bead's, or the bulge's while that is half
        // behind the bezel. there from the first frame, and gone before there is no
        // room for it.
        Sign {
            readonly property real tip: body.drop ? body.drop.y + body.drop.r : 0
            shown: body.ease((tip - 30) / 36) * (1 - body.ease(burst.position / 0.45))
            name: body.hint
            x: (body.drop?.x ?? 0) - width / 2
            y: Math.max(body.drop?.y ?? 0, tip / 2) - height / 2
            rotation: -body.rotation
            scale: 1.4 * (0.6 + 0.4 * shown)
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
