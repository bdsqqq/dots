// OverlayHost.qml
// Per-screen overlay container for ephemeral UI like volume/brightness OSD.
// Why: OSDs need to appear above all content without taking exclusive zone.
//      The host stays fullscreen for easy positioning, but the mask restricts
//      the live layer region to the loaded OSD so it does not steal clicks.
// the osd sits bottom centre, clear of the control center and notices that
// own the top right.
// glass OSDs refract a snapshot of the screen taken as the host maps, before
// the OSD paints (the capture would include it otherwise; ../docs/DESIGN.md).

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
    // the host covers the whole output so its coordinates are the snapshot's.
    // the osd sits bottom centre, its shadow this far clear of the edge
    // (docs/MATERIAL.md, "own space, not just z").
    property real bottomClearance: Design.Theme.t.space6
    readonly property real spill: Design.Theme.t.liquidGlass.spill
    // read-only: the loaded osd's bounds on the output including its shadow,
    // or null. notices coexist with it only while disjoint (shell.qml).
    readonly property var reserved: osdLoader.item
        ? Logic.inflate(Logic.osdRect({ width: width, height: height }, { width: osdLoader.item.width, height: osdLoader.item.height }, spill, bottomClearance), spill)
        : null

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

    // the output, captured live while the host is mapped; the osd stays
    // hidden until the first frame lands, or GlassBackdrop's deadline passes
    // and it shows the black face until one does.
    // the host covers the whole output, so its origin is the output's.
    Primitives.GlassBackdrop {
        id: backdrop
        screen: root.screen
        mapped: root.visible
    }

    Binding {
        when: osdLoader.item !== null
        target: osdLoader.item
        property: "backdrop"
        value: backdrop.texture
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

    property var hideTimer: null

    Item {
        anchors.fill: parent

        Loader {
            id: osdLoader
            anchors.bottom: parent.bottom
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.bottomMargin: root.bottomClearance + root.spill
            visible: backdrop.revealed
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
