// OverlayHost.qml
// Per-screen overlay container for ephemeral UI like volume/brightness OSD.
// Why: OSDs need to appear above all content without taking exclusive zone.
//      The host stays fullscreen for easy positioning, but the mask restricts
//      the live layer region to the loaded OSD so it does not steal clicks.
// glass OSDs refract a snapshot of the screen taken as the host maps, before
// the OSD paints (the capture would include it otherwise; ../docs/DESIGN.md).

import Quickshell
import Quickshell.Wayland
import QtQuick

import "../design" as Design

PanelWindow {
    id: root

    required property var screen
    // keeps the osd clear of the bar; the host itself covers the whole output
    // so its coordinates are the snapshot's.
    property real topInset: 0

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
    mask: Region {
        item: osdLoader.visible && osdLoader.item ? osdLoader.item : emptyMask
    }

    // one frame of the output, captured each time the host maps and dropped
    // when it unmaps. screencopy only runs while the window is mapped, so the
    // host maps fully transparent first and reveals the osd once the frame
    // lands, or after 150ms with the black face alone.
    ScreencopyView {
        id: capture
        anchors.fill: parent
        captureSource: root.visible ? root.screen : null
        live: false
    }

    // the capture's node isn't a texture provider; this is, at capture
    // resolution (physical px). hides the capture itself.
    ShaderEffectSource {
        id: backdrop
        anchors.fill: parent
        sourceItem: capture
        hideSource: true
        visible: false
        textureSize: capture.sourceSize
    }

    readonly property bool backdropReady: capture.hasContent
    property bool backdropTimedOut: false

    Timer {
        running: root.visible && !root.backdropReady
        interval: 150
        onTriggered: root.backdropTimedOut = true
    }

    onVisibleChanged: if (!visible) backdropTimedOut = false

    Binding {
        when: osdLoader.item !== null
        target: osdLoader.item
        property: "backdrop"
        // a frame that lands after the black fallback is showing would capture
        // the osd itself, so a timed-out showing stays black until it hides.
        value: root.backdropReady && !root.backdropTimedOut ? backdrop : null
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
    screen: root.screen

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-overlay-host"

    // covers the bar's zone too, without reserving space: see topInset.
    exclusionMode: ExclusionMode.Ignore

    property var hideTimer: null

    Item {
        anchors.fill: parent

        Loader {
            id: osdLoader
            anchors.top: parent.top
            anchors.right: parent.right
            anchors.topMargin: root.topInset + Design.Theme.t.space3
            anchors.rightMargin: Design.Theme.t.space3
            visible: root.backdropReady || root.backdropTimedOut
            active: false
            sourceComponent: null
        }
    }

    // show(component, props, {timeoutMs})
    // why: components are loaded on demand and destroyed after hide to keep
    //      memory usage minimal. timeout ensures ephemeral ui doesn't linger.
    function show(component, props, options) {
        const timeoutMs = options?.timeoutMs ?? 2000

        if (hideTimer) {
            hideTimer.stop()
            hideTimer.destroy()
            hideTimer = null
        }

        const shouldReload = osdLoader.sourceComponent !== component || osdLoader.item === null

        if (shouldReload) {
            osdLoader.active = false
            osdLoader.sourceComponent = component
            osdLoader.active = true
        }

        if (osdLoader.item && props) {
            for (const key in props) {
                osdLoader.item[key] = props[key]
            }
        }

        const timer = Qt.createQmlObject(
            `import QtQuick; Timer { interval: ${timeoutMs}; running: true; onTriggered: { root.hide(); } }`,
            root
        )
        hideTimer = timer
    }

    function hide() {
        osdLoader.active = false
        osdLoader.sourceComponent = null

        if (hideTimer) {
            hideTimer.stop()
            hideTimer.destroy()
            hideTimer = null
        }
    }
}
