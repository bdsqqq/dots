// NavigationBlob.qml
// what a navigation swipe looks like: a black bead that comes out of the bezel
// under the finger, trails a neck behind it, and pops once the action is
// confirmed. it only draws: the caller recognises the gesture, runs the action and
// says which of the two ends it gets.
//
// it stands in for what a finger can't move itself: workspaces, columns and the
// overview. a panel follows its finger and needs no stand-in, so there is no bead
// for the notification center, nor before a direction is decided, when the finger
// may still be pulling one.
//
// it is the launcher's drop at two thirds (launcher/droplet.ts), in the same
// field and shader (LiquidGlass.qml `pour`), turned to the edge it hangs from. it
// has no backdrop, so it is bezel black throughout and needs no capture.
//
// on "right" and "bottom" the bead carries a glyph of what navigation.ts navAction
// gives for the direction. there it also leads the finger, or the fingertip would
// cover the glyph.
//
// a new contact never waits for the last one's end: that plays out where it is,
// on a second body, while the new bead comes out. so does a contact that turns
// away from navigation and back.
//
// idle rule: a pop and a retract end; a finger held still moves nothing
// (Fluid.qml), and at rest nothing is drawn.
//
//   PanelWindow {                       // full screen, input mask empty
//       visible: blob.active
//       NavigationBlob { id: blob }
//   }
//
// @prop active - read-only: something is drawn or moving. bind the window to this
//   and not to `visible`, which a hidden parent turns off
// @prop phase - read-only: the newest bead's "idle" | "held" | "popping" |
//   "retracting". "idle" too under a finger that has none. the last one may still
//   be playing out: `active` counts both
// @prop hint - read-only: the glyph the newest bead shows, named for the action:
//   "workspace-up" | "workspace-down" | "column-left" | "column-right" |
//   "overview", or "" for none. it stays through a pop or a retract
// @fn begin(zone, x, y) - a finger landed on "left", "right" or "bottom". draws
//   nothing yet. here and below x and y are px in the parent, which it fills. a
//   bead still held retracts
// @fn follow(x, y, direction, progress) - it moved. direction: "left", "right",
//   "up", "down", or null while undecided. progress: 0..1 of the way to the
//   action; 1 looks about to let go, but only pop() does. it may change direction
//   as often as the finger does: the first that navigates brings the bead out, the
//   next only change its glyph. one that doesn't navigate sends it back into the
//   edge, and so does null on "right", where the finger may be turning to pull the
//   center; on the others null only clears the glyph
// @fn pop() - the action happened: the bead tears off and is gone in ~0.2s
// @fn retract() - it didn't: back along the neck into the edge
// @fn reset() - gone at once, e.g. as the output rotates
//   follow, pop and retract do nothing without a finger held, so an action that
//   fires mid-swipe may pop() and leave the lift's retract() in

import QtQuick
import QtQuick.Shapes
import "../design" as Design
import "FrameLogic.js" as Logic

Item {
    id: root

    anchors.fill: parent
    visible: active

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
            core.current = core.current === one ? two : one
            core.current.begin(core.zone, core.landed)
        } else if (hint === "" && (direction || core.zone === "right")) {
            core.current.say("")
            core.current.retract()
            return
        }
        core.current.follow(x, y, direction, progress, core.zone === "left" ? "" : hint)
    }
    function pop(): void {
        core.zone = ""
        core.current.pop()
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

        // "idle" | "held" | "popping" | "retracting"
        property string phase: "idle"
        property string zone: "bottom"
        // in the output's px: it may get its size only once the window maps.
        property point landed
        property point finger
        property real progress: 0
        property string hint: ""
        // how far out it was as it was let go.
        property real leftAt: 1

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
            phase = "held"
            out.to(1)
        }
        function follow(x: real, y: real, direction: var, progress: real, hint: string): void {
            finger = Qt.point(x, y)
            body.progress = Math.min(Math.max(progress || 0, 0), 1)
            const along = (direction === "left" || direction === "right") === (zone === "bottom")
            // undecided between two, it stays as it is.
            const to = direction ? (along ? 1 : 0) : sideways.target
            if (sideways.target !== to) sideways.to(to)
            if (grown.target !== body.progress) grown.to(body.progress)
            say(hint)
        }
        // what no longer holds is gone at once; what now does comes in on its own.
        function say(next: string): void {
            if (next === hint) return
            hint = next
            told.snap(0)
            if (next !== "") told.to(1)
        }
        function pop(): void {
            if (phase !== "held") return
            phase = "popping"
            burst.to(1)
        }
        function retract(): void {
            if (phase !== "held") return
            leftAt = out.position
            phase = "retracting"
            out.to(0)
        }
        function finish(): void {
            phase = "idle"
            out.snap(0)
            sideways.snap(0)
            burst.snap(0)
            grown.snap(0)
            told.snap(0)
            hint = ""
        }

        // 0 behind the bezel, 1 under the finger.
        Fluid {
            id: out
            onPositionChanged: if (body.phase === "retracting" && position < 0.02) body.finish()
            onRested: if (body.phase === "retracting") body.finish()
        }
        // 0 it is pulled into the screen and goes as deep as the finger; 1 along the
        // edge: it comes out with progress, and on the left stays near it whatever
        // the finger's depth.
        Fluid { id: sideways }
        // `progress` as drawn: a finger that changes its mind starts over, the shape doesn't.
        Fluid { id: grown; tuning: Design.Theme.t.fluidTrack }
        // 1 the glyph is all there.
        Fluid { id: told; tuning: Design.Theme.t.layerEnter }
        // 0 whole, 1 popped. what is left past .9 is too small to see.
        Fluid { id: burst; onPositionChanged: if (body.phase === "popping" && position > 0.9) body.finish() }

        // launcher/droplet.ts Drop.
        readonly property var drop: {
            if (phase === "idle") return null
            const at = turned(finger)
            const from = turned(landed)
            const tear = ease(burst.position / 0.4)

            // the neck's foot trails the finger, ever further behind but never by 72px.
            const moved = at.x - from.x
            const trail = Math.sign(moved) * Logic.rubberband(Math.abs(moved), 72)
            // as it comes out the two part; going back, the foot stays and the bead returns to it.
            const root = at.x - trail * (phase === "retracting" ? leftAt : out.position)

            const swell = burst.position < 0.3 ? 1 + 0.14 * ease(burst.position / 0.3) : 1.14 * (1 - ease((burst.position - 0.3) / 0.6))
            const r = 26 + 8 * grown.position
            const pulled = Logic.resist(Math.max(at.y - from.y, 0), 0, 96, 48)
            // with a glyph it stays ahead of the finger, however deep: also after a turn.
            const lead = zone === "left" ? 0 : 28
            const drift = zone === "left" ? 0.15 : 1
            const deep = 16 + lead + pulled + (32 * grown.position + (drift - 1) * pulled) * sideways.progress
            const y = deep - (deep + r + 2) * (1 - out.position)

            // how much of it is out: the joins go with it, or some would be left at the end.
            const shown = Math.min(Math.max((y + r + 2) / 70, 0), 1)
            const waist = ease(grown.position) * shown
            return {
                root: root,
                x: phase === "retracting" ? root + trail * out.position : at.x,
                y: y + 10 * tear,
                r: r * swell,
                neck: (Math.min(r * (1 - 0.68 * waist), r + y) + 1) * (1 - tear) - 1,
                tear: tear,
                foot: 38 * shown * (2 - shown) * (1 - tear),
                shoulder: 40 * waist * shown * (1 - tear)
            }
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
            // all black, no rim, light or shadow, as the launcher's is at the bezel.
            spec: Object.assign({}, Design.Theme.t.liquidGlass, { spill: 0, shadow: 0, edgeLight: 0, rimLit: 0, rimBottom: 0, rimQuiet: 0 })
            tint: ({ from: [0, 0], to: [0, 1], startVeil: 1, endVeil: 1 })
            // the shader draws nothing without a shape: one far off the output.
            shapes: [{ x: -9999, y: -9999, width: 1, height: 1, metrics: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 } }]
            pour: ({ drop: drop, x: -start, y: 0 })
        }

        // gone before the bead is smaller than it, or half behind the bezel.
        Sign {
            shown: told.progress * body.ease((out.position - 0.5) / 0.5) * (1 - body.ease(burst.position / 0.45))
            name: body.hint
            x: (body.drop?.x ?? 0) - width / 2
            y: (body.drop?.y ?? 0) - height / 2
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
        // dimmed into the bead's black, not see-through: a stroke's overlaps would show.
        readonly property color ink: {
            const c = Design.Theme.t.bezelForeground
            return Qt.rgba(c.r * 0.65 * shown, c.g * 0.65 * shown, c.b * 0.65 * shown, 1)
        }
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
