pragma Singleton

// Tokens.qml
// Design token constants. Centralized so changes propagate everywhere.
// Why: hardcoded values scattered across components make consistent theming impossible.
//      tokens enable systematic adjustments without hunting through files.

import QtQuick
import Quickshell
import Quickshell.Io
import "../primitives/FrameLogic.js" as Logic

Item {
    id: root
    visible: false

    readonly property string stateRoot: Quickshell.env("XDG_STATE_HOME") || Quickshell.env("HOME") + "/.local/state"
    readonly property string modePath: stateRoot + "/theme-mode"
    property string mode: "dark"
    readonly property bool isLight: mode === "light"

    // e-ink base16 colors retained for host theme bridges and older components.
    property color base00: isLight ? "#CCCCCC" : "#101010"
    property color base01: isLight ? "#C2C2C2" : "#3D3D3D"
    property color base02: isLight ? "#B8B8B8" : "#4A4A4A"
    property color base03: isLight ? "#AEAEAE" : "#5E5E5E"
    property color base04: isLight ? "#9A9A9A" : "#727272"
    property color base05: isLight ? "#868686" : "#C2C2C2"
    property color base06: isLight ? "#5E5E5E" : "#CCCCCC"
    property color base07: isLight ? "#333333" : "#EEEEEE"

    // Fluid Functionalism surface ladder, ported from app/globals.css.
    // why: components should consume the same elevation model as the upstream library:
    //      light mode uses subtle floor colors + shadows; dark mode uses additive lightness.
    property color surface1: isLight ? "#FAFAFA" : "#171717"
    property color surface2: isLight ? "#FCFCFC" : "#1E1E1E"
    property color surface3: isLight ? "#FFFFFF" : "#252525"
    property color surface4: isLight ? "#FFFFFF" : "#2C2C2C"
    property color surface5: isLight ? "#FFFFFF" : "#333333"
    property color surface6: isLight ? "#FFFFFF" : "#3A3A3A"
    property color surface7: isLight ? "#FFFFFF" : "#414141"
    property color surface8: isLight ? "#FFFFFF" : "#484848"

    property color background: surface1
    property color foreground: isLight ? "#171717" : "#F5F5F5"
    property color card: surface3
    property color cardForeground: foreground
    property color mutedSurface: surface2
    property color mutedForeground: isLight ? "#737373" : "#A3A3A3"
    property color accent: isLight ? "#E5E5E5" : "#525252"
    property color accentForeground: foreground
    property color selected: isLight ? "#D4D4D4" : "#525252"
    property color ring: isLight ? "#E5E5E5" : "#404040"
    property color input: isLight ? "#E5E5E5" : "#404040"
    property color border: overlayColor(isLight ? 0.12 : 0.12)
    property color hover: overlayColor(0.06)
    property color activeOverlay: overlayColor(0.10)
    // Compatibility semantic colors - mapped to Fluid tokens.
    property color black: background
    property color white: foreground
    property color glass: card
    property color glassHover: overlayOn(card, 0.06)
    property color glassBorder: border
    property color fg: foreground
    property color muted: mutedForeground
    property color subtle: isLight ? "#A3A3A3" : "#737373"
    property color bg: card
    property color bgHover: hover
    property color active: selected
    property color inactive: accent

    // spacing scale
    property int space1: 4
    property int space2: 8
    property int space3: 12
    property int space4: 16
    property int space6: 24
    property int space8: 32

    // typography scale
    property int text2xs: 11
    property int textXs: 12
    property int textSm: 14
    property int textBase: 16
    property int text2xl: 24

    // font families. words are SF Pro; numbers (clock, percents, workspace
    // indices) stay Berkeley Mono so digits keep a fixed width and don't jitter
    // as values change.
    readonly property string fontSans: "SF Pro"
    readonly property string fontNumeric: "Berkeley Mono"

    // semantic typography, after apple's text styles (sizes in logical px).
    // every Text in the shell picks one of these through primitives/T.qml.
    //   caption   11  timestamps, app names, tertiary detail
    //   footnote  12  secondary values, subtitles
    //   body      14  rows, inputs, primary text
    //   headline  14  semibold: card and section titles
    //   title     17  semibold: panel titles
    property int textCaption: text2xs
    property int textFootnote: textXs
    property int textBody: textSm
    property int textTitle: 17
    readonly property int weightRegular: Font.Normal
    readonly property int weightEmphasis: Font.DemiBold
    // older names, kept so callers migrate without breaking.
    property int bodySm: textFootnote
    property int bodyMd: textBody
    property int titleLg: text2xl

    // layout: one inset for everything inside a card, so titles, sliders and
    // rows share a left edge. hover/selection backgrounds bleed past it.
    property int cardPadding: space4
    // frame roles pair a declared radius with a padding (see primitives/Frame.qml).
    // padding excludes the inside border.
    property int cardRadius: radiusMd
    property int cardBorder: 0
    // the launcher: 8 net inset, so a field at radiusSm nests to 24 − 8 = 16.
    // no border; on glass the rim is drawn inside the outline.
    property int panelRadius: radiusLg
    property int panelPadding: space2
    property int panelBorder: 0
    property int rowHeight: 32
    property int rowBleed: space2
    property int iconColumn: 20
    property int barHeight: 32

    // the bar, notifications and screen corners are the screen's bezel: pure
    // black in both modes, so they read as the edge of the display.
    readonly property color bezel: "#000000"
    readonly property color bezelForeground: "#F5F5F5"
    // the screen's rounded corners (ScreenCorners.qml); the edge blur paints
    // them black too (primitives/shaders/edgeblur.frag cornerRadius).
    readonly property int screenCornerRadius: 8
    readonly property color bezelMuted: "#737373"
    readonly property color bezelHover: Qt.rgba(1, 1, 1, 0.08)
    readonly property color bezelPressed: Qt.rgba(1, 1, 1, 0.14)

    // liquid glass (Frame material "glass"): a face refracting a snapshot of
    // the screen under one veil, stained (near-black) by default or clear
    // (docs/MATERIAL.md). ink on stained glass is the light set below plus
    // bezelHover/bezelPressed, in both modes. read by
    // primitives/shaders/liquidglass.frag; lengths in logical px. the rim is
    // drawn inside the outline and takes no layout space.
    // legacy `glass*` above are the solid card's aliases, not these.
    // glass refracts the live output (primitives/GlassBackdrop.qml) when the
    // running niri hides it from capture (../niri/home.nix, niri after
    // 689c1e91); Compositor.qml probes that, so true only allows it. false:
    // one frozen frame per showing, the bar on the wallpaper.
    readonly property bool liveBackdrop: true
    // the least ms between live glass captures (ScreencopyView frameInterval,
    // ../quickshell-screencopy-frame-interval.patch): 33 caps it at ~30 Hz.
    // the bevel only refracts a ~12px rim and the face is near-black, so motion
    // behind it reads fine at 30 Hz; uncapped it follows the client, a capture
    // and a full glass repaint per frame of a 144 Hz game.
    readonly property int liveBackdropIntervalMs: 33
    // how long a showing waits for its first live frame before it loads the
    // fallback wallpaper: past the usual 25-45ms (docs/RESEARCH.md), early
    // enough to decode by GlassBackdrop's 250ms deadline.
    readonly property int liveBackdropPrefetchMs: 50

    readonly property var liquidGlass: ({
        stainedVeil: 0.94,   // black over face and bevel for the `stained` tint
        clearVeil: 0.38,     // the `clear` tint's faint grey: light ink reads over the painting and over white, the painting still shows (docs/refs/3, 6)
        clearLift: 0.03,     // lift toward white, scaled by 1 − veil
        insetLift: 0.10,     // the same for inset lenses (not drawn yet)
        bevelMax: 14,        // bevel width per shape: min(bevelMax, bevelShare × shortest side)
        bevelShare: 0.16,
        bevelDepth: 3,       // glass height at the bevel's inner edge, × bevel width
        refraction: 2.0,     // > 1 pushes edge samples past the middle: mirrored rim
        ior: 1.5,
        rimLit: 0.40,        // white 1px inner rim toward the top-left light
        rimBottom: 0.42,     // ... along the bottom
        rimQuiet: 0.10,      // ... on the quiet sides
        rimDamp: 0.88,       // rim × (1 − rimDamp × veil)
        edgeLight: 0.74,     // siri's bright line along the bottom, white added over the content; googlass.frag has the four edge values too
        edgeFrom: 0.68,      // ... from where the outline faces this far down (the normal's y)
        edgeFull: 0.97,      // ... full from here
        edgeGlow: 0.16,      // ... and a glow just inside it, × the line
        fresnel: 0.35,
        contact: 1.2,        // darker ring just inside the edge
        glare: 0.25,
        glareRadius: 3,
        shadow: 0.18,
        shadowRadius: 14,
        shadowOffsetY: 4,
        spill: 18,           // paint past the outline: shadowRadius + shadowOffsetY
        merge: 24            // the launcher's smooth-min k: lobes closer than 12 join (primitives/glass.ts). LiquidGlass defaults to 0, no join
    })

    // ink: the colours content draws with. controls take one as `ink` and
    // default to the mode's; glass frames pass glassInk to their content, so
    // the dark palette applies locally instead of switching the global mode.
    // ring: a focused field's stroke; well, hover, pressed: field and row
    // fills at rest, hovered (or selected) and pressed.
    readonly property var ink: ({
        fg: foreground,
        muted: mutedForeground,
        subtle: subtle,
        line: border,
        ring: ring,
        well: mutedSurface,
        hover: hover,
        pressed: activeOverlay,
        fill: active,
        fillDisabled: muted,
        onFill: bg,
        preview: overlayOn(accent, 0.18),
        thumbRing: border
    })
    readonly property var glassInk: ({
        fg: bezelForeground,
        muted: "#B8B8B8",
        subtle: bezelMuted,
        line: Qt.rgba(1, 1, 1, 0.12),
        ring: Qt.rgba(1, 1, 1, 0.28),
        well: Qt.rgba(1, 1, 1, 0.05),
        hover: bezelHover,
        pressed: bezelPressed,
        fill: "#525252",
        fillDisabled: "#B8B8B8",
        onFill: "#252525",
        preview: "#717171",
        thumbRing: "transparent"
    })
    // the launcher's content: glassInk pushed to pure white, with muted text
    // closer to fg, so subtitles and the placeholder read on its tall face.
    readonly property var launcherInk: Object.assign({}, glassInk, { fg: "#FFFFFF", muted: "#D6D6D6" })

    // radius scale. Fluid's default shape is pill; rounded is available for denser surfaces.
    // nested shapes use radiusInner: a card's radius minus its padding, so
    // corners stay concentric.
    property int radiusSm: 8
    property int radiusMd: 20
    property int radiusLg: 24
    property int radiusXl: 28
    property int radiusRoundedSm: 8
    property int radiusRoundedMd: 12
    property int radiusPill: 20
    property int radiusInner: Math.max(4, radiusMd - cardPadding)

    // motion timing from Fluid Functionalism spring tokens.
    property int durationFast: 80
    property int durationMed: 160
    property int durationSlow: 240

    // where the two volume buttons are on the built-in panel, held in native
    // landscape: the edge ("top" or "bottom"), how far along the screen (0
    // left, 1 right) the middle between them is, and the end volume up is at.
    // the volume OSD sits there and primitives/osd.ts works out every other
    // orientation from it, so if it is off or backwards, change it here.
    // tapped beside them on the panel: x 1645 and 1790 of 1920. Lenovo's top
    // view of the Legion Go 2 has the same place, and + on the right:
    // https://download.lenovo.com/pccbbs/pubs/legion_go_8/user_guide/en/index.html
    property var volumeButtons: ({ edge: "top", at: 0.894, up: "right" })

    // springs for anything a finger moves (primitives/Fluid.qml), as Apple's
    // (response s, bounce); see docs/FLUID.md.
    // surface: open and close. release: a drag let go toward open. droplet: torn
    // off the edge, into the launcher.
    property var fluidSurface: Logic.spring(0.35, 0)
    property var fluidRelease: Logic.spring(0.40, 0.15)
    property var fluidDroplet: Logic.spring(0.45, 0.30)
    property var fluidPress: Logic.spring(0.25, 0.30)
    property var fluidTrack: Logic.spring(0.10, 0)
    // layers: the panels over the desktop (primitives/Slide.qml `near`).
    // opened by a tap one starts layerNear px short of home, at layerScale about
    // the edge it belongs to, transparent and blurred by layerBlur px, and all of
    // it resolves on one spring: 95% in 125 ms, 85 ms to leave. layerBack: the
    // rest of the way home from a finger. layerThrow: the most px one thrown out
    // still moves as it goes.
    property real layerNear: 24
    property real layerScale: 0.95
    property int layerBlur: 16
    property var layerEnter: Logic.spring(0.26, 0)
    property var layerExit: Logic.spring(0.18, 0)
    property var layerBack: Logic.spring(0.28, 0.10)
    property real layerThrow: 96
    // px a pressed control grows on its short side: it swells under the
    // finger. negative (-4) shrinks it instead; this is the only switch.
    property real pressSwell: 4

    function overlayColor(alpha) {
        return isLight ? Qt.rgba(0, 0, 0, alpha) : Qt.rgba(1, 1, 1, alpha)
    }

    function overlayOn(base, alpha) {
        const overlay = isLight ? 0 : 1
        return Qt.rgba(
            base.r * (1 - alpha) + overlay * alpha,
            base.g * (1 - alpha) + overlay * alpha,
            base.b * (1 - alpha) + overlay * alpha,
            base.a
        )
    }

    function surfaceLevel(level) {
        return Math.max(1, Math.min(8, level))
    }

    function elevatedLevel(substrate, offset, cap) {
        return surfaceLevel(Math.min(substrate + offset, cap ?? 8))
    }

    function surface(level) {
        switch (surfaceLevel(level)) {
            case 1: return surface1
            case 2: return surface2
            case 3: return surface3
            case 4: return surface4
            case 5: return surface5
            case 6: return surface6
            case 7: return surface7
            case 8: return surface8
            default: return surface3
        }
    }

    function elevatedSurface(substrate, offset, cap) {
        return surface(elevatedLevel(substrate, offset, cap))
    }

    function shadowOpacity(level) {
        const clamped = Math.max(1, Math.min(8, level))
        return isLight ? 0.035 + clamped * 0.012 : 0.12 + clamped * 0.018
    }

    function shadowRadius(level) {
        const clamped = Math.max(1, Math.min(8, level))
        return Math.pow(2, clamped - 1)
    }

    function applyMode(content) {
        const next = (content || "").trim()
        root.mode = next === "light" ? "light" : "dark"
    }

    FileView {
        id: themeModeFile
        path: root.modePath
        blockLoading: false
        blockWrites: false
        watchChanges: true
        printErrors: false
    }

    Connections {
        target: themeModeFile

        function onLoaded() {
            root.applyMode(themeModeFile.text())
        }

        function onLoadFailed() {
            root.mode = "dark"
        }
    }
}
