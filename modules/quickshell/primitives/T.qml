// T.qml
// the shell's only text style entry point: every label picks a semantic size
// and tone here, never a raw pixelSize or colour.
//
// @prop size - "caption" | "footnote" | "body" | "headline" | "title"
//   (old names: "bodySm" = footnote, "bodyMd" = body, "titleLg" = 24px)
// @prop tone - "fg" | "muted" | "subtle" | "bg", or the bezel's: "bezel" |
//   "bezelMuted" (text on the always-black bar and notifications)
// @prop ink - colours for fg/muted/subtle; a glass frame passes its own
//   (Frame.ink) so text on glass stays light in both modes
// @prop numeric - set for numbers (percents, clocks): fixed-width Berkeley Mono
//   instead of SF Pro, so changing values don't shift the layout

import QtQuick
import "../design" as Design

Text {
    id: root

    property string tone: "fg"
    property string size: "body"
    property bool numeric: false
    property var ink: Design.Theme.t.ink
    // a vibrant glass face's ink: the set for the part of the face under this
    // label (Frame.inkAt), not the whole face's average.
    readonly property var localInk: ink && ink.frame ? ink.frame.inkAt(root) : ink

    readonly property bool emphasized: size === "headline" || size === "title"

    font.family: numeric ? Design.Theme.t.fontNumeric : Design.Theme.t.fontSans
    font.weight: emphasized ? Design.Theme.t.weightEmphasis : Design.Theme.t.weightRegular
    // freetype draws the glyphs (hinted, at the real pixel size) instead of Qt's
    // distance-field text, which renders soft at fractional scale.
    renderType: Text.NativeRendering
    // labels that may run long (names, ssids) set elide themselves; eliding by
    // default lets a layout squeeze short values like the clock to nothing.

    color: {
        switch (tone) {
            case "muted": return localInk.muted
            case "subtle": return localInk.subtle
            case "bg": return Design.Theme.t.background
            case "bezel": return Design.Theme.t.bezelForeground
            case "bezelMuted": return Design.Theme.t.bezelMuted
            default: return localInk.fg
        }
    }

    font.pixelSize: {
        switch (size) {
            case "caption": return Design.Theme.t.textCaption
            case "footnote":
            case "bodySm": return Design.Theme.t.textFootnote
            case "title": return Design.Theme.t.textTitle
            case "titleLg": return Design.Theme.t.titleLg
            default: return Design.Theme.t.textBody
        }
    }

    // only animate what's on screen: a frame resolving its ink while hidden
    // (Frame.inkReady) shows its final colours, not a fade through the others.
    // a light↔dark flip of the ink (vibrant ink) snaps: fading through
    // mid-grey would be unreadable on every backdrop. fixed tones (bezel hover
    // and focus, bg) keep their fade.
    readonly property bool followsInk: tone === "fg" || tone === "muted" || tone === "subtle"
    Behavior on color {
        id: fade
        enabled: root.visible
        ColorAnimation {
            duration: root.followsInk
                && (root.color.hslLightness > 0.5) !== (Qt.color(fade.targetValue).hslLightness > 0.5)
                ? 0 : Design.Theme.t.durationFast
        }
    }
}
