// GlassBackdrop.qml
// what a window's glass refracts: its output, captured live while the window
// is mapped, or a wallpaper image. one per window; pass `texture` to every
// glass painter in it (Frame's or LiquidGlass's `backdrop`), never capture
// per delegate.
//
// live (design/Compositor.qml liveCapture: Tokens.liveBackdrop, and the
// running niri carries and accepts the hide rule): niri hides the glass layers
// from this shell's screen captures (../../niri/{home,default}.nix), so the
// capture is the desktop behind the glass and follows it as it changes. the
// view asks for the next frame on each paint; niri sends one only when the
// output takes damage outside the hidden layers, so a still desktop is idle
// and the glass's own repaints don't feed back.
//
// screencopy only runs while the window is mapped, so the window maps with
// its glass hidden (opacity 0, empty input region) and reveals once
// `revealed` turns true: on the first frame, or 250ms after mapping with
// `texture` null (the opaque black face) until a frame lands. the deadline
// counts from mapping, not from Compositor's probe, so a stalled probe can't
// hold a showing hidden: nothing captures before `probed`, and a showing
// revealed by the deadline first stays as frozen glass would.
//
// frozen, with `liveBackdrop: false` (the kill switch) or a compositor
// without the hide rule (live, it would feed the glass back into itself): one
// frame per showing. the glass itself is in that capture, so a frame landing
// after the 250ms deadline would photograph the revealed glass; a timed-out
// showing stays black until it unmaps.
//
// `live` follows Compositor.liveCapture, which a niri config reload can flip
// while mapped. that only toggles the view's `live`: once a showing has a
// capture source it keeps it until unmap (cycling it crashed quickshell), so
// glass gone frozen keeps its last frame and stops asking for more. with a
// wallpaper it shows that instead (black while it decodes), never the capture:
// a frame already asked for still lands, and may have the glass in it.
//
// place it as a direct child of the window's content item: `texture` covers
// the whole output in window coordinates, offset by -outputOrigin, so glass
// maps its own position onto the capture without stretching.
//
// @prop screen - the window's output
// @prop mapped - the window's visibility; the capture source follows it, never
//   toggled while mapped (cycling it crashed quickshell; ../docs/RESEARCH.md)
// @prop active - keep a live capture following the output. false holds the
//   last frame and requests none (glass faded out, or a bar over a fullscreen
//   game); turning it back on fetches a fresh frame. default true
// @prop outputOrigin - the window's top-left on that output, logical px
// @prop live - capture continuously instead of once per showing. defaults to
//   Compositor.liveCapture; may change while mapped
// @prop wallpaper - an image url: with `live`, the fallback when no capture
//   lands by the deadline (no screencopy, e.g. an unsupported compositor);
//   without it, used instead of a capture (revealed as soon as mapped, black
//   until or unless the image loads). cropped like swaybg's `-m fill`
//   (glass.ts fillCrop), so it lines up with the wallpaper swaybg draws on
//   this output. held in memory only while it can stand in: from startup with
//   `liveBackdrop: false`; once probed, while `live` is false; with `live`,
//   from Tokens.liveBackdropPrefetchMs into a showing without a frame (so it
//   is usually decoded by the deadline, else black until it is) until a frame
//   lands or the window unmaps. capture-only windows leave it empty
// @prop mipmap - give the texture mip levels, for a pass that blurs it by
//   reading coarser levels (the notification center's edge). default false
// @prop texture - read-only texture provider, or null for the black face
// @prop ready, timedOut, revealed - read-only; reveal the glass on `revealed`

import QtQuick
import QtQuick.Window
import Quickshell
import Quickshell.Wayland
import "FrameLogic.js" as Logic
import "../design" as Design

Item {
    id: root

    required property var screen
    required property bool mapped
    property point outputOrigin: Qt.point(0, 0)
    property bool live: Design.Compositor.liveCapture
    property bool active: true
    property url wallpaper: ""
    property bool mipmap: false

    // a window against a side can grow or scroll through the entire column.
    // liquidglass.frag and googlass.frag: near a weak gradient the Fresnel sample
    // can travel (14 + 2) / .05 * 1.6 + 14 * .35 = 516.9px. leave room
    // for filtering, even when a closing card is down to a sliver.
    property real glassColumn: 0
    property bool fromLeft: false
    // output-local logical pixels. keep it fixed until unmap or output change.
    property rect region: {
        const step = Number.isInteger(pixelRatio * 2) ? 2 : 4
        const span = Math.ceil(glassColumn / step) * step + 520
        return glassColumn > 0 && aligned && width > span
            ? Qt.rect(fromLeft ? 0 : width - span, 0, span, height)
            : Qt.rect(0, 0, 0, 0)
    }
    // only the edge shader scales UVs for a compact top crop. other painters
    // need the original normalized coordinates even for off-centre captures.
    property bool compact: false
    readonly property rect delivered: "frameRegion" in capture
        ? capture.frameRegion : Qt.rect(0, 0, 0, 0)
    // Never paint a guessed crop if the actual buffer or the settled
    // window disagrees. Retry on the same context.
    readonly property bool wrongScale: delivered.width > 0 && (
        capture.sourceSize.width !== Math.round(delivered.width * pixelRatio)
        || capture.sourceSize.height !== Math.round(delivered.height * pixelRatio))
    readonly property bool mismatch: wrongScale || (delivered.width > 0 && delivered !== region)
    onMismatchChanged: if (mismatch) Qt.callLater(capture.correctFrame)
    onWrongScaleChanged: if (wrongScale) Qt.callLater(capture.correctFrame)
    // Keep sampling the last accepted copy while the rotated frame is in flight.
    readonly property bool holding: capture.accepted && mismatch && !showWallpaper
    readonly property bool usable: capture.hasContent && (!mismatch || capture.accepted)
    readonly property rect frame: usable && !showWallpaper ? delivered : Qt.rect(0, 0, 0, 0)
    readonly property bool cropped: frame.width > 0 && frame.height > 0
    // pad the center's right-hand strip to a power of two, on the unused
    // side. the edge shader can now keep the rounding of full-width UVs.
    readonly property bool rightStrip: compact && cropped && frame.x > 0
    readonly property real sourceScaleX: rightStrip ? width * pixelRatio / 1024 : 1
    readonly property real sourceScaleY: compact && cropped ? height * pixelRatio / Math.round(frame.height * pixelRatio) : 1

    // the full capture can outlive a change of placement. copy only the
    // texels the lens can use now; moving the tile never waits for damage.
    property var copyBounds: null
    readonly property bool aligned: Logic.glassAligned(width, height, pixelRatio)
    readonly property var tile: copyBounds && !mipmap && !showWallpaper && capture.hasContent && aligned
        && (cropped || (capture.sourceSize.width === width * pixelRatio && capture.sourceSize.height === height * pixelRatio))
        ? Logic.glassTile(root, copyBounds, pixelRatio) : null

    readonly property bool hasWallpaper: wallpaper.toString().length > 0
    // capture at all: always when live, else only without a wallpaper.
    readonly property bool capturing: live || !hasWallpaper
    // `live` is settled: nothing captures or reveals before.
    readonly property bool probed: Design.Compositor.probed
    // no frame in this showing yet. `mapped`: unmapping drops the frame before
    // it resets the timers' latches.
    readonly property bool waiting: mapped && !usable
    // decoded it is ~25MB, so load it only to stand in. `live` is false until
    // probed: that alone doesn't ask for it.
    readonly property bool wantWallpaper: hasWallpaper && (!Design.Tokens.liveBackdrop || (probed && !capturing) || (waiting && prefetch.due))
    // the image stands in: no capture, or a live one that missed its deadline.
    readonly property bool showWallpaper: hasWallpaper && (!capturing || (waiting && timedOut))
    // Another window may already know this output's fractional scale.
    // Ignore its hint once this surface has received its own scale.
    readonly property real windowRatio: QsWindow.window ? QsWindow.window.devicePixelRatio : 1
    readonly property var scaleEntry: capture.supported ? Design.Compositor.scales.forScreen(screen) : null
    readonly property real pixelRatio: !settled && Number.isInteger(windowRatio) && scaleEntry?.ratio
        ? scaleEntry.ratio : windowRatio
    property bool settled: false
    onWindowRatioChanged: if (mapped && scaleEntry && (settled || !Number.isInteger(windowRatio))) scaleEntry.ratio = windowRatio
    // Geometry changes and reconnects clear hints even for windows that
    // stay mapped. Let the current batch of output changes finish first.
    readonly property bool missingScale: mapped && scaleEntry?.ratio === 0 && (settled || !Number.isInteger(windowRatio))
    onMissingScaleChanged: if (missingScale) Qt.callLater(() => {
        if (missingScale) scaleEntry.ratio = windowRatio
    })
    readonly property bool ready: showWallpaper ? image.status === Image.Ready : usable
    onReadyChanged: if (ready && !showWallpaper) capture.accepted = true
    readonly property bool timedOut: latch.timedOut
    readonly property bool revealed: mapped && (timedOut || probed && (!capturing || ready))
    // frozen mode: a late frame shows the glass itself, so stay black.
    readonly property Item texture: ready && (live || showWallpaper || !timedOut) ? provider : null
    // the wallpaper's part on this output, in image px.
    readonly property var crop: ready && showWallpaper
        ? Logic.fillCrop({ width: width, height: height }, { width: image.implicitWidth, height: image.implicitHeight })
        : null

    width: screen ? screen.width : 0
    height: screen ? screen.height : 0

    onMappedChanged: if (!mapped) {
        latch.timedOut = false
        prefetch.due = false
        capture.held = false
        capture.accepted = false
        capture.regional = false
        settled = false
    }

    Timer {
        id: latch
        // latched for this showing; reset on unmap. runs from mapping until
        // the showing can reveal on its own.
        property bool timedOut: false
        running: root.mapped && !timedOut && !(root.probed && (!root.capturing || root.ready))
        interval: 250
        onTriggered: timedOut = true
    }

    Timer {
        id: prefetch
        // latched for this showing; reset on unmap.
        property bool due: false
        running: root.hasWallpaper && root.waiting && !root.wantWallpaper
        interval: Design.Tokens.liveBackdropPrefetchMs
        onTriggered: due = true
    }

    ScreencopyView {
        id: capture
        // use the actual buffer aspect: at 1.5x niri rounds 85 rows to 128
        // physical pixels. fitting that into 85 would letterbox the copy.
        width: root.cropped ? sourceSize.width / root.pixelRatio : root.width
        height: root.cropped ? sourceSize.height / root.pixelRatio : root.height
        property bool configured: false
        // set for this showing; kept until unmap even if `capturing` drops.
        property bool held: false
        property bool accepted: false
        readonly property bool wanted: configured && root.mapped && root.probed && root.capturing
        // The protocol is chosen at source assignment. A later rules
        // probe must neither switch it nor cycle a mapped source.
        property bool regional: false
        property real requestedScale: 0
        // A remap can report 2, then 1, then the fractional scale. Start
        // with the first usable region, not a timer guess (even 125ms can
        // be early). Only wait for a swap if the scale is still unknown.
        readonly property bool supported: "captureRegion" in capture && Design.Compositor.regionCapture
        readonly property bool needsScale: supported && (root.mipmap || root.glassColumn > 0)
        readonly property bool canStart: wanted && (!needsScale || root.region.width > 0 || root.aligned || root.scaleEntry?.ratio > 0)
        onCanStartChanged: if (canStart) start()
        Connections {
            target: root.mapped && !root.settled && capture.supported ? root.Window.window : null
            function onFrameSwapped() {
                root.settled = true
                if (root.scaleEntry) root.scaleEntry.ratio = root.windowRatio
                capture.start()
            }
        }
        function start(): void {
            if (!wanted || held) return
            regional = supported
            requestedScale = root.pixelRatio
            held = true
        }
        onHasContentChanged: if (hasContent && root.mismatch) Qt.callLater(correctFrame)
        function correctFrame(): void {
            if (!wanted || !held || !regional || !hasContent || !root.mismatch) return
            // Never take another frozen shot once the glass is visible.
            if ((!root.live || !root.active) && (root.timedOut || accepted)) return
            // A parked frame can carry the old rectangle with the new
            // output transform. That isn't evidence of a scale change.
            const transposed = sourceSize.width === Math.round(root.delivered.height * root.pixelRatio)
                && sourceSize.height === Math.round(root.delivered.width * root.pixelRatio)
            if ((root.wrongScale && !transposed) || requestedScale !== root.pixelRatio) regional = false
            captureFrame()
        }
        Timer {
            running: capture.wanted && !capture.held && !capture.canStart
            // No swap: leave 50ms for a full capture before the deadline.
            interval: latch.interval - 50
            onTriggered: capture.start()
        }
        captureSource: held && root.mapped ? root.screen : null
        // never paints in the scene: as the provider's source, hideSource
        // hides it; with the wallpaper standing in, a capture held after
        // `live` turned off still has its frame, so this hides it. only
        // then: a capture still waiting for its first frame keeps painting
        // as before (nothing to show) so its delivery is untouched.
        opacity: root.mismatch || (root.showWallpaper && capture.hasContent) ? 0 : 1
        // frozen until revealed: the first frame comes with the source.
        live: root.live && root.active && root.revealed
        // ~30 Hz cap; only patched quickshell has it, and QML reloads from the
        // checkout before an activation brings the binary, so set it only
        // where it exists.
        Component.onCompleted: {
            if ("frameInterval" in capture) capture.frameInterval = Design.Tokens.liveBackdropIntervalMs
            if ("captureRegion" in capture) capture.captureRegion = Qt.binding(() => regional ? root.region : Qt.rect(0, 0, 0, 0))
            configured = true
        }
    }

    // at its own size; the provider crops it. clearing the source frees it
    // (measured: Qt's pixmap cache doesn't keep one this big). never painted
    // in the scene, only into the provider (Qt renders an invisible sourceItem
    // into its ShaderEffectSource): hideSource hides only the current source,
    // so as a visible item it painted behind a fullscreen window's veil
    // whenever the capture was the source.
    Image {
        id: image
        visible: false
        source: root.wantWallpaper ? root.wallpaper : ""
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
        sourceItem: root.showWallpaper ? image : capture
        hideSource: true
        live: !root.holding
        mipmap: root.mipmap
        readonly property vector4d sampleUV: root.tile ? Qt.vector4d(root.width * root.pixelRatio / root.tile.width,
            root.height * root.pixelRatio / root.tile.height, -root.tile.x / root.tile.width, -root.tile.y / root.tile.height)
            : Qt.vector4d(1, 1, 0, 0)
        sourceRect: root.crop ? Qt.rect(root.crop.x, root.crop.y, root.crop.width, root.crop.height)
            : root.tile ? Qt.rect(root.tile.x / root.pixelRatio - root.frame.x, root.tile.y / root.pixelRatio - root.frame.y,
                root.tile.width / root.pixelRatio, root.tile.height / root.pixelRatio)
            : root.rightStrip ? Qt.rect(capture.width - 1024 / root.pixelRatio, 0, 1024 / root.pixelRatio, capture.height)
            : root.cropped && !root.compact ? Qt.rect(-root.frame.x, -root.frame.y, root.width, root.height)
            : Qt.rect(0, 0, 0, 0)
        // a wallpaper texture at the output's physical px: left at 0, Qt sizes
        // it as the crop (image px) × the device scale, ~4× the memory. the
        // window's ratio is the fractional scale (1.5); Screen's is Qt's
        // integer output scale (2).
        textureSize: root.tile ? Qt.size(root.tile.width, root.tile.height)
            : root.rightStrip ? Qt.size(1024, capture.sourceSize.height)
            : !root.showWallpaper && (!root.cropped || root.compact) ? capture.sourceSize : Qt.size(Math.round(root.width * root.pixelRatio), Math.round(root.height * root.pixelRatio))
    }
}
