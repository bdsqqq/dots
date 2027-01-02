// NiriGlass.qml
// one piece of glass drawn by niri, below the window and in the frame it draws
// what is behind in, so it can't trail as a screen capture does
// (../../niri/niri-shell-glass.patch, ../quickshell-shell-glass.patch). the
// material is LiquidGlass.qml's, from the same source (shaders/glass-*.glsl);
// it loads this where it may.
//
// it is painted where this item is, in the window's paint order and with the
// opacity and the rectangular clips of its ancestors, all read as the frame is
// made. always below the window's own ink: nothing the window paints can be
// behind it. not under a `layer`, a scale or a turn that isn't by quarters.
//
// load it by url, not by name: a reload brings it to a shell whose quickshell
// has no ShellGlass yet. that one skips what is between the `//@` lines, and if
// it fails to load at all, `supported` is just as false.
//
// @prop values - glass.ts `niriLens`, or [] for no glass
// @prop supported - read-only: the running niri draws it

import QtQuick
import Quickshell.Wayland

Item {
    id: root

    property var values: []
    property Item glass
    readonly property bool supported: glass?.supported ?? false

    //@ if hasVersion(0, 3, ["niri-shell-glass"])
    glass: ShellGlass {
        parent: root
        anchors.fill: parent
        values: root.values
    }
    //@ endif
}
