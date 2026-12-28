// LoginGlass.qml
// a round or capsule button of the wake prompt's dark glass: it dents and leans
// toward the finger, wobbles when a tap counts, and eases back when it doesn't
// (../niri/niri-wake-prompt.patch, `Glass`). the springs' numbers are from there.
//
// the item's bounds are the glass; the ring is drawn outside them, at 1/0.9 of
// the radius. without the shader (software rendering, or it fails to load) it
// is a plain gradient that shrinks when pressed.
//
// QtQuick only, like LoginScreen.qml. idle rule: the frame callback runs only
// while something moves; a still finger costs nothing.
//
// @prop interactive - takes taps
// @prop ring - brightness of the ring around it, 0 for none
// @prop light - brightness of the body
// @prop shaded - read-only: the shader draws it
// @prop moving - read-only: a spring is still going
// @prop sway - read-only: sideways shake, -1..1, for the owner to apply
// @signal tapped() - released on the glass
// @fn nudge() - shake it: no

import QtQuick
import "primitives/FrameLogic.js" as Logic

Item {
    id: root

    property bool interactive: true
    Accessible.onPressAction: if (visible && enabled && interactive) tapped()
    property real ring: 0
    property real light: 1
    property url shader: Qt.resolvedUrl("primitives/shaders/loginglass.frag.qsb")

    readonly property bool shaded: GraphicsInfo.api !== GraphicsInfo.Software && fx.status !== ShaderEffect.Error
    readonly property bool moving: frames.running
    readonly property bool pressed: touch.held
    readonly property real sway: springs.sway.x
    default property alias content: inside.data

    signal tapped

    function nudge(): void {
        springs.kick("sway", 0, 34, 0.22, 0.2);
        springs.run();
    }

    onRingChanged: {
        springs.kick("ring", ring, 0, 0.35, 1);
        springs.run();
    }
    Component.onCompleted: springs.ring = { x: ring, v: 0, to: ring, omega: 1, zeta: 1 }
    onInteractiveChanged: if (!interactive) touch.letGo(false)
    onVisibleChanged: if (!visible) touch.letGo(false)

    QtObject {
        id: springs

        property var depth: still()
        property var leanX: still()
        property var leanY: still()
        property var stretch: still()
        property var sway: still()
        property var ring: still()
        readonly property var names: ["depth", "leanX", "leanY", "stretch", "sway", "ring"]

        function still(): var {
            return { x: 0, v: 0, to: 0, omega: 1, zeta: 1 };
        }

        /** heads elsewhere from where it is and as fast as it is, plus a push. */
        function kick(name: string, to: real, push: real, response: real, zeta: real): void {
            const s = springs[name];
            springs[name] = { x: s.x, v: s.v + push, to: to, omega: 2 * Math.PI / response, zeta: zeta };
        }

        function run(): void {
            frames.running = true;
        }

        function step(dt: real): void {
            let going = false;
            for (const name of names) {
                const s = springs[name];
                if (s.x === s.to && s.v === 0) continue;
                const next = Logic.springStep(s, s.to, s.omega, s.zeta, dt);
                const done = Logic.springSettled(next, s.to, 0.002);
                springs[name] = Object.assign({}, s, done ? { x: s.to, v: 0 } : next);
                if (!done) going = true;
            }
            if (!going) frames.running = false;
        }
    }

    FrameAnimation {
        id: frames
        onTriggered: springs.step(frameTime)
    }

    ShaderEffect {
        id: fx

        readonly property real radius: Math.min(root.width, root.height) / 1.8
        readonly property real spill: radius * 0.1
        readonly property size size: Qt.size(width, height)
        readonly property real pixel: 1 / Screen.devicePixelRatio
        // however fast it is pressed, it stays within its ring.
        readonly property real depth: Math.min(Math.max(springs.depth.x, -1), 1.6)
        readonly property vector2d lean: Qt.vector2d(Math.min(Math.max(springs.leanX.x, -1.2), 1.2), Math.min(Math.max(springs.leanY.x, -1.2), 1.2))
        readonly property real stretch: Math.min(Math.max(springs.stretch.x, -1), 1)
        readonly property real ring: springs.ring.x
        readonly property real light: root.light

        anchors.fill: parent
        anchors.margins: -spill
        visible: root.shaded
        fragmentShader: root.shader
    }

    Item {
        anchors.fill: parent
        visible: !root.shaded

        Rectangle {
            anchors.fill: parent
            anchors.margins: -fx.spill
            radius: Math.min(width, height) / 2
            color: "transparent"
            border.width: Math.max(2, fx.radius * 0.015)
            border.color: Qt.rgba(fx.ring, fx.ring, fx.ring, 1)
            visible: root.ring > 0
        }
        Rectangle {
            anchors.fill: parent
            radius: Math.min(width, height) / 2
            scale: 1 - 0.05 * fx.depth
            opacity: root.light
            border.width: 1
            border.color: "#5A5A5A"
            gradient: Gradient {
                GradientStop { position: 0; color: "#262626" }
                GradientStop { position: 1; color: "#111111" }
            }
        }
    }

    Item {
        id: inside
        anchors.fill: parent
    }

    MouseArea {
        id: touch

        property bool held: false
        property point at: Qt.point(0, 0)

        /** -1..1 across the glass, or null off it. */
        function within(x: real, y: real): var {
            const r = Math.min(width, height) / 2;
            const dx = Math.max(Math.abs(x - width / 2) - (width / 2 - r), 0);
            const dy = Math.max(Math.abs(y - height / 2) - (height / 2 - r), 0);
            return Math.hypot(dx, dy) <= r ? Qt.point(2 * x / width - 1, 2 * y / height - 1) : null;
        }

        function lean(to: point, depth: real, response: real, zeta: real): void {
            springs.kick("depth", depth, 0, response, zeta);
            springs.kick("leanX", to.x, 0, response, zeta);
            springs.kick("leanY", to.y, 0, response, zeta);
            springs.run();
        }

        function hold(to: point): void {
            // fingers are never quite still.
            if (held && Math.hypot(to.x - at.x, to.y - at.y) < 0.05) return;
            held = true;
            at = to;
            lean(to, 1, 0.25, 0.7);
        }

        function letGo(counts: bool): void {
            if (!held) return;
            held = false;
            lean(Qt.point(0, 0), 0, counts ? 0.28 : 0.25, counts ? 0.24 : 0.9);
            if (counts) springs.kick("stretch", 0, 9, 0.24, 0.24);
        }

        anchors.fill: parent
        enabled: root.interactive
        preventStealing: true
        onPressed: mouse => {
            const to = within(mouse.x, mouse.y);
            if (to) hold(to);
            else mouse.accepted = false;
        }
        onPositionChanged: mouse => {
            if (!held) return;
            const to = within(mouse.x, mouse.y);
            // sliding off gives up the tap, as in the wake prompt.
            if (to) hold(to);
            else letGo(false);
        }
        onReleased: {
            if (!held) return;
            letGo(true);
            root.tapped();
        }
        onCanceled: letGo(false)
    }
}
