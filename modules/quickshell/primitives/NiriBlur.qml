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
//   together with the window's own frame. with `partial` also { part, partWidth,
//   partTop, partFade }: the corner below partTop and partWidth wide (1), or all
//   but that (2), so each of two windows blurs exactly what it darkens
// @prop supported - read-only: the running niri draws it
// @prop partial - read-only: and can do so behind a part of a window

import QtQuick
import Quickshell.Wayland

QtObject {
    id: root

    property var window: null
    property var ask: null
    property QtObject blur
    readonly property bool supported: blur?.supported ?? false
    readonly property bool partial: supported && (blur?.partsSupported ?? false)

    //@ if hasVersion(0, 3, ["niri-edge-blur"])
    blur: EdgeBlur {
        window: root.window
        enabled: root.ask !== null
        topBand: root.ask?.topBand ?? 0
        topBlur: root.ask?.topBlurMax ?? 0
        rightBand: root.ask?.band ?? 0
        rightProgress: root.ask?.progress ?? 0
        rightBlur: root.ask?.blurMax ?? 0
        // an older one has the blur but not the parts.
        Component.onCompleted: {
            if (!("partsSupported" in this)) return
            part = Qt.binding(() => root.ask?.part ?? 0)
            partWidth = Qt.binding(() => root.ask?.partWidth ?? 0)
            partTop = Qt.binding(() => root.ask?.partTop ?? 0)
            partFade = Qt.binding(() => root.ask?.partFade ?? 0)
        }
    }
    //@ endif
}
