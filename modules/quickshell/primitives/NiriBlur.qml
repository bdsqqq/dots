// NiriBlur.qml
// the blur behind a window's edges, drawn by niri in the frame it draws the
// windows in, so it can't trail behind them as a screen capture does
// (../../niri/niri-edge-blur.patch, ../quickshell-edge-blur.patch). only the
// blur: the window draws its veil over it.
//
// load it by url, not by name: a reload brings it to a shell whose quickshell
// has no EdgeBlur yet. that one skips what is between the `//@` lines, and if
// it fails to load at all, `supported` is just as false.
//
// @prop window - the window to blur behind
// @prop ask - what to blur (shaders/edgeblur.frag has the same names): { topBand,
//   topBlurMax, band, progress, blurMax }, or null for nothing. it goes on screen
//   together with the window's own frame. with `shares` also { seamTop, seamEnd,
//   topVeil, rightVeil }: nothing above seamTop, and from there to seamEnd it
//   comes in under these veils (center.ts seamLayer); an end of 0 for no seam
// @prop supported - read-only: the running niri draws it
// @prop shares - read-only: and blurs what several windows ask for once, by the
//   largest radius

import QtQuick
import Quickshell.Wayland

QtObject {
    id: root

    property var window: null
    property var ask: null
    property QtObject blur
    readonly property bool supported: blur?.supported ?? false
    readonly property bool shares: supported && (blur?.seamSupported ?? false)

    //@ if hasVersion(0, 3, ["niri-edge-blur"])
    blur: EdgeBlur {
        window: root.window
        enabled: root.ask !== null
        topBand: root.ask?.topBand ?? 0
        topBlur: root.ask?.topBlurMax ?? 0
        rightBand: root.ask?.band ?? 0
        rightProgress: root.ask?.progress ?? 0
        rightBlur: root.ask?.blurMax ?? 0
        // an older one has the blur but not the seam.
        Component.onCompleted: {
            if (!("seamSupported" in this)) return
            seamTop = Qt.binding(() => root.ask?.seamTop ?? 0)
            seamEnd = Qt.binding(() => root.ask?.seamEnd ?? 0)
            topVeil = Qt.binding(() => root.ask?.topVeil ?? 0)
            rightVeil = Qt.binding(() => root.ask?.rightVeil ?? 0)
        }
    }
    //@ endif
}
