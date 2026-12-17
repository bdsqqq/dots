// T.qml
// the shell's only text style entry point: every label picks a semantic size
// and tone here, never a raw pixelSize or colour.
//
// @prop size - "caption" | "footnote" | "body" | "headline" | "title"
//   (old names: "bodySm" = footnote, "bodyMd" = body, "titleLg" = 24px)
// @prop tone - "fg" | "muted" | "subtle" | "bg", or the bezel's: "bezel" |
//   "bezelMuted" (text on the always-black bar and notifications)
// @prop ink - colours for fg/muted/subtle; a glass frame passes its own
//   (Frame.ink) so text on glass stays light in both modes. an ink with a
//   `keyline` colour (Tokens.clearGlassInk) draws a tight dark keyline behind
//   the glyphs, so light text on clear glass survives a white backdrop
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
            case "muted": return ink.muted
            case "subtle": return ink.subtle
            case "bg": return Design.Theme.t.background
            case "bezel": return Design.Theme.t.bezelForeground
            case "bezelMuted": return Design.Theme.t.bezelMuted
            default: return ink.fg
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

    // one offscreen pass, only for inks that ask for it. Text.Outline is a
    // hard 1px stroke that fattens the glyphs; Keyline fades out instead.
    layer.enabled: ink.keyline !== undefined
    layer.sourceRect: Qt.rect(-3, -3, width + 6, height + 6)
    layer.effect: Keyline { color: root.ink.keyline }

    Behavior on color {
        ColorAnimation { duration: Design.Theme.t.durationFast }
    }
}
