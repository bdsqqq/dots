// GlassBackdrop.qml
// what a window's glass refracts: one frozen frame of its output, captured
// each time the window maps and dropped when it unmaps, or a wallpaper image.
// one per window; pass `texture` to every glass painter in it (Frame's or
// LiquidGlass's `backdrop`), never capture per frame or per delegate.
//
// screencopy only runs while the window is mapped and includes the window
// itself, so the window maps with its glass hidden (opacity 0, empty input
// region), this captures, and the window reveals once `revealed` turns true:
// on the first frame, or after 250ms with `texture` null (the opaque black
// face). a frame landing after that would photograph the revealed glass, so
// a timed-out showing stays black until it unmaps. see ../docs/DESIGN.md.
//
// place it as a direct child of the window's content item: `texture` covers
// the whole output in window coordinates, offset by -outputOrigin, so glass
// maps its own position onto the snapshot without stretching.
//
// @prop screen - the window's output
// @prop mapped - the window's visibility; the capture source follows it, never
//   toggled while mapped (cycling it crashed quickshell; ../docs/RESEARCH.md)
// @prop outputOrigin - the window's top-left on that output, logical px
// @prop wallpaper - an image url to use instead of a capture: no screencopy,
//   revealed as soon as mapped, black until (or unless) the image loads.
//   cropped like swaybg's `-m fill` (glass.ts fillCrop), so it lines up with
//   the wallpaper swaybg draws on this output
// @prop texture - read-only texture provider, or null for the black face
// @prop ready, timedOut, revealed - read-only; reveal the glass on `revealed`

import QtQuick
import QtQuick.Window
import Quickshell
import Quickshell.Wayland
import "FrameLogic.js" as Logic

Item {
    id: root

    required property var screen
    required property bool mapped
    property point outputOrigin: Qt.point(0, 0)
    property url wallpaper: ""

    readonly property bool snapshot: wallpaper.toString().length === 0
    // the window's fractional scale; follows it when the output's scale changes.
    readonly property real pixelRatio: QsWindow.window ? QsWindow.window.devicePixelRatio : 1
    readonly property bool ready: snapshot ? capture.hasContent : image.status === Image.Ready
    readonly property bool timedOut: latch.timedOut
    readonly property bool revealed: mapped && (!snapshot || ready || timedOut)
    readonly property Item texture: ready && !timedOut ? provider : null
    // the wallpaper's part on this output, in image px.
    readonly property var crop: ready && !snapshot
        ? Logic.fillCrop({ width: width, height: height }, { width: image.implicitWidth, height: image.implicitHeight })
        : null

    width: screen ? screen.width : 0
    height: screen ? screen.height : 0

    onMappedChanged: if (!mapped) latch.timedOut = false

    Timer {
        id: latch
        // latched for this showing; reset on unmap.
        property bool timedOut: false
        running: root.snapshot && root.mapped && !root.ready && !timedOut
        interval: 250
        onTriggered: timedOut = true
    }

    ScreencopyView {
        id: capture
        anchors.fill: parent
        captureSource: root.snapshot && root.mapped ? root.screen : null
        live: false
    }

    // at its own size; the provider crops it.
    Image {
        id: image
        source: root.wallpaper
        asynchronous: true
    }

    // the capture's node isn't a texture provider; this is, at the source's
    // resolution (physical px for a capture). hides the source, and isn't
    // drawn itself.
    ShaderEffectSource {
        id: provider
        x: -root.outputOrigin.x
        y: -root.outputOrigin.y
        width: root.width
        height: root.height
        visible: false
        sourceItem: root.snapshot ? capture : image
        hideSource: true
        sourceRect: root.crop ? Qt.rect(root.crop.x, root.crop.y, root.crop.width, root.crop.height) : Qt.rect(0, 0, 0, 0)
        // a wallpaper texture at the output's physical px: left at 0, Qt sizes
        // it as the crop (image px) × the device scale, ~4× the memory. the
        // window's ratio is the fractional scale (1.5); Screen's is Qt's
        // integer output scale (2).
        textureSize: root.snapshot ? capture.sourceSize : Qt.size(Math.round(root.width * root.pixelRatio), Math.round(root.height * root.pixelRatio))
    }
}
