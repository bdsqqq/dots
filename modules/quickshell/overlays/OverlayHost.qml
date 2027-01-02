// OverlayHost.qml
// Per-screen overlay container for ephemeral UI like volume/brightness OSD.
// Why: OSDs need to appear above all content without taking exclusive zone.
//      The host stays fullscreen for easy positioning, but the mask restricts
//      the live layer region to the loaded OSD so it does not steal clicks.
// the osd sits at the volume buttons of the built-in panel and bottom centre
// elsewhere, clear of the bar, the notices and the display prompt
// (../primitives/osd.ts). it leaves `timeoutMs` after the last show() or the
// last finger or pointer on it, never under one.
// glass OSDs refract a snapshot of the screen taken as the host maps, before
// the OSD paints (the capture would include it otherwise; ../docs/DESIGN.md).
// where niri draws the glass itself (../primitives/NiriGlass.qml) nothing is
// captured, and it reveals at once.
// once revealed the glass materializes (GlassMotion drives the osd's
// `progress`); its timeout dematerializes it with input already dropped, and
// only then unloads, so texture and window stay up while it settles. a black
// fallback shows at full progress, no ramp. an owner taking the screen
// (`hide()`) still unmaps at once: never photograph the exit.
//
// @prop turned - the built-in panel's transform (verticals/displays.ts), ""
//   for any other output and while it isn't known
// @prop topInset - the bar's height while it shows, else 0
// @prop taken - what it keeps clear of on this output, as rects
// @prop holes - what others take of a finger there: left out of its mask
//   (../primitives/Cover.qml), so a pull from the edge above it is still one

import Quickshell
import Quickshell.Wayland
import QtQuick

import "../design" as Design
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Logic

PanelWindow {
    id: root

    // PanelWindow already has `screen`; redeclaring it shadowed the window's
    // own (as ControlCenter.qml found), so the reservation and snapshot could
    // read another output.
    required screen
    property string turned: ""
    property real topInset: 0
    property var taken: []
    property var holes: []
    // floating, its shadow this far clear of the edge
    // (docs/MATERIAL.md, "own space, not just z").
    property real bottomClearance: Design.Theme.t.space6
    readonly property real spill: Design.Theme.t.liquidGlass.spill
    // read-only: the bounds the loaded osd may grow to, including its shadow,
    // or null. notices coexist with it only while disjoint (shell.qml).
    readonly property var reserved: osdLoader.item ? osdLoader.item.reserved : null
    readonly property bool holdsBar: !!osdLoader.item?.down && !Logic.osdClear({ width, height }, place, Design.Theme.t.barHeight, [], spill)

    // where it is. kept for a whole showing, so it doesn't wander with the
    // notices, unless the output turns or something comes up over it; under a
    // finger only a turn moves it, and ends the press.
    property var place: null
    property string placedOn: ""
    function settle(): void {
        if (!visible || !osdLoader.item) return
        const on = [width, height, turned].join(" ")
        const turn = on !== placedOn
        if (osdLoader.item.held && !turn) return
        const out = { width: width, height: height }
        if (!turn && Logic.osdClear(out, place, topInset, taken, spill)) return
        if (turn) osdLoader.item.letGo()
        placeIt()
    }
    function placeIt(): void {
        placedOn = [width, height, turned].join(" ")
        place = Logic.osdPlace({ width: width, height: height }, turned, Design.Theme.t.volumeButtons, topInset, taken, spill, bottomClearance)
    }
    onWidthChanged: Qt.callLater(settle)
    onHeightChanged: Qt.callLater(settle)
    onTurnedChanged: Qt.callLater(settle)
    onTopInsetChanged: Qt.callLater(settle)
    onTakenChanged: Qt.callLater(settle)

    // only materialize when an osd exists.
    // why: an always-visible fullscreen PanelWindow can intercept pointer input
    //      across the monitor even when transparent.
    visible: osdLoader.item !== null
    color: "transparent"

    // constrain the surface + input region to the active osd bounds.
    // why: the host stays fullscreen for easy positioning, but only the osd
    //      itself should exist as an interactive layer-shell region.
    // the osd is invisible while its snapshot is being taken; region geometry
    // ignores visibility, so gate on it or that blank rect eats clicks.
    mask: Primitives.Cover {
        holes: root.holes
        item: osdLoader.enabled && osdLoader.item ? osdLoader.item.hit : emptyMask
    }

    // the output, captured live while the host is mapped; the osd stays
    // hidden until the first frame lands, or GlassBackdrop's deadline passes
    // and it shows the black face until one does.
    // the host covers the whole output, so its origin is the output's.
    readonly property bool drawnByNiri: niriGlass.item?.supported ?? false
    readonly property bool revealed: drawnByNiri ? visible : backdrop.revealed
    onRevealedChanged: materialize()
    Loader {
        id: niriGlass
        source: Qt.resolvedUrl("../primitives/NiriGlass.qml")
    }
    Primitives.GlassBackdrop {
        id: backdrop
        screen: root.screen
        mapped: root.visible && !root.drawnByNiri
        // no captures while the osd is faded out.
        active: motion.progress > 0
        // a 180° turn puts the same showing in the opposite corner.
        // keep the frame: a pending damage request can wait indefinitely.
        copyBounds: osdLoader.item?.samples ?? null
    }

    Binding {
        when: osdLoader.item !== null
        target: osdLoader.item
        property: "backdrop"
        value: backdrop.texture
    }

    // dismissing: input is gone, the glass is dematerializing.
    property bool closing: false

    Primitives.GlassMotion {
        id: motion
        onHidden: if (root.closing) root.unload()
    }

    Binding {
        when: osdLoader.item !== null
        target: osdLoader.item
        property: "progress"
        value: motion.progress
    }

    Binding {
        when: osdLoader.item !== null
        target: osdLoader.item
        property: "place"
        value: root.place
    }

    Binding {
        when: osdLoader.item !== null
        target: osdLoader.item
        property: "closing"
        value: root.closing
    }

    // materialize on reveal; a timed-out (black) showing skips the ramp.
    function materialize(): void {
        if (!revealed || !osdLoader.item || closing) return
        motion.shown = true
        // timed out and still black: no ramp. a live frame that landed late
        // restores the texture without clearing timedOut, and then a retrigger
        // mid-dismiss reverses the spring like any other showing.
        if (!drawnByNiri && backdrop.timedOut && !backdrop.texture) motion.snap(1)
    }

    Item {
        id: emptyMask
        width: 0
        height: 0
    }

    // cover the whole screen for positioning flexibility
    anchors.top: true
    anchors.bottom: true
    anchors.left: true
    anchors.right: true

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-overlay-host"

    // covers the bar's zone too, without reserving space.
    exclusionMode: ExclusionMode.Ignore

    Loader {
        id: osdLoader
        anchors.fill: parent
        visible: root.revealed
        enabled: visible && motion.progress > 0 && !root.closing
        active: false
        sourceComponent: null
    }

    // a finger or a pointer on it stops the clock; letting go starts it over.
    Timer {
        id: hideTimer
        onTriggered: root.dismiss()
    }
    function linger(): void {
        if (!osdLoader.item || closing) return
        if (osdLoader.item.held) hideTimer.stop()
        else hideTimer.restart()
    }
    Connections {
        target: osdLoader.item
        function onHeldChanged(): void {
            root.linger()
            Qt.callLater(root.settle)
        }
    }

    // show(component, {timeoutMs}): `component` takes `place` and has what
    // OsdVolume.qml has.
    // why: components are loaded on demand and destroyed after hide to keep
    //      memory usage minimal. timeout ensures ephemeral ui doesn't linger.
    function show(component, options) {
        hideTimer.interval = options?.timeoutMs ?? 2000
        // a retrigger mid-dismiss turns the spring around with its velocity.
        closing = false

        if (osdLoader.sourceComponent !== component || osdLoader.item === null) {
            osdLoader.active = false
            motion.shown = false
            motion.snap(0)
            placeIt()
            osdLoader.sourceComponent = component
            osdLoader.active = true
        } else settle()
        linger()
        materialize()
    }

    // another output shows it now: this one goes as soon as nothing is on it.
    function leave(): void {
        hideTimer.interval = 0
        linger()
    }

    // the timeout: drop input now, dematerialize, unload once settled.
    function dismiss() {
        hideTimer.stop()
        if (!osdLoader.item) return
        closing = true
        if (motion.progress <= 0 && motion.settled) unload()
        else motion.shown = false
    }

    // an owner takes the screen: unmap at once, never photograph the exit.
    function hide() {
        unload()
    }

    function unload() {
        hideTimer.stop()
        closing = false
        motion.shown = false
        motion.snap(0)
        osdLoader.active = false
        osdLoader.sourceComponent = null
    }
}
