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
//   together with the window's own frame
// @prop supported - read-only: the running niri draws it

import QtQuick
import Quickshell.Wayland

QtObject {
    id: root

    property var window: null
    property var ask: null
    property QtObject blur
    readonly property bool supported: blur?.supported ?? false

    //@ if hasVersion(0, 3, ["niri-edge-blur"])
    blur: EdgeBlur {
        window: root.window
        enabled: root.ask !== null
        topBand: root.ask?.topBand ?? 0
        topBlur: root.ask?.topBlurMax ?? 0
        rightBand: root.ask?.band ?? 0
        rightProgress: root.ask?.progress ?? 0
        rightBlur: root.ask?.blurMax ?? 0
    }
    //@ endif
}
