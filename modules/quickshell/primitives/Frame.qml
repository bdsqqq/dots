// Frame.qml
// a surface that owns its inset and its four corners. it resolves its radii
// from a role's declared radius and the metrics of the frame it sits in, and
// publishes the result as `metrics` for the frames inside it (FrameLogic.js,
// from frame.ts; see ../docs/DESIGN.md).
//
// the caller injects the enclosing frame: `outer: card.metrics`, never found
// by walking parents, so a clip box or wrapper in between can't change the
// answer. leave `outer` null for a root.
//
// lays out one child, inset by padding + border; the frame's implicit size is
// the child's plus twice that inset.
//
// @prop role - "card" | "panel" | "field": the declared radius / padding /
//   border defaults (field: inputs, buttons and row highlights, 8 / 0 / 0)
// @prop outer - the enclosing frame's metrics, or null for a root
// @prop material - "solid" | "glass" | "highlight"
// @prop fit - "nested" | "force" | "cover" | "start" | "end"; covers need outer
// @prop radius, padding, border, margin, mask - overrides; 0 is a value.
//   margin is the caller's own signed margin: lay it out with the same value.
//   mask: four bits (1 topLeft, 2 topRight, 4 bottomRight, 8 bottomLeft).
// @prop backdrop - glass only: a texture provider covering the output, what
//   the glass refracts (GlassBackdrop's texture). null draws the black face.
// @prop tint - glass only: "stained" (default) | "clear" | a fade; see
//   LiquidGlass.qml
// @prop spec - glass only: the liquidGlass tokens it's drawn and sampled
//   with (default Theme.t.liquidGlass); a grouped frame passes its painter's
// @prop lightInk, darkInk - glass only: the sets `ink` picks between
//   (default glassInk, glassInkDark)
// @prop grouped - glass only: skip this frame's own glass; a LiquidGlass
//   behind a stack paints it merged with its neighbours (see LiquidGlass.qml)
// @prop fill, stroke - solid and highlight: fill and border colours; default
//   to the card colour (or the mode's hover) and the mode's border. set them
//   for state colours or on glass
// @prop ink - read-only colours for content: glass's light set on glass,
//   the mode's otherwise. clear glass over a backdrop flips to the dark set
//   when what's under it is bright (vibrant ink, VibrantInk.qml). pass it to
//   labels, symbols and controls.
// @prop inkTone - read-only "light" | "dark": the set `ink` resolved to
// @prop inkReady - read-only; false while vibrant ink is still sampling (at
//   most VibrantInk's deadline). a window revealing glass waits on it too.
// @prop metrics - read-only {topLeft, topRight, bottomRight, bottomLeft,
//   padding, border}; pass it as the next frame's `outer`.

import QtQuick
import "../design" as Design
import "FrameLogic.js" as Logic

Item {
    id: root

    default property alias contentData: content.data

    property string role: "card"
    property var outer: null
    property string material: "solid"
    property string fit: "nested"

    readonly property var roleSpec: {
        const t = Design.Theme.t
        switch (role) {
            case "card": return { radius: t.cardRadius, padding: t.cardPadding, border: t.cardBorder }
            case "panel": return { radius: t.panelRadius, padding: t.panelPadding, border: t.panelBorder }
            case "field": return { radius: t.radiusSm, padding: 0, border: 0 }
            default:
                console.warn("Frame: unknown role", role)
                return { radius: t.cardRadius, padding: t.cardPadding, border: t.cardBorder }
        }
    }

    property real radius: roleSpec.radius
    property real padding: roleSpec.padding
    property real border: roleSpec.border
    property real margin: 0
    property int mask: Logic.allCorners
    property Item backdrop: null
    property bool grouped: false
    property var tint: "stained"
    property var spec: Design.Theme.t.liquidGlass
    property var lightInk: Design.Theme.t.glassInk
    property var darkInk: Design.Theme.t.glassInkDark
    property color fill: material === "highlight" ? Design.Theme.t.hover : Design.Theme.t.card
    property color stroke: Design.Theme.t.border

    readonly property bool glass: material === "glass"
    readonly property bool vibrant: glass && tint === "clear" && backdrop !== null
    readonly property string inkTone: vibrant && vibrantInk.item ? vibrantInk.item.tone : "light"
    readonly property bool inkReady: !vibrant || (vibrantInk.item !== null && vibrantInk.item.resolved)
    readonly property var ink: !glass ? Design.Theme.t.ink
        : inkTone === "dark" ? root.darkInk : root.lightInk
    readonly property real inset: padding + border
    readonly property var metrics: Logic.resolveFrame({
        radius: radius,
        padding: padding,
        border: border,
        margin: margin,
        mask: mask,
        fit: fit,
        outer: outer,
        width: width,
        height: height
    })

    readonly property Item body: content.children.length > 0 ? content.children[0] : null
    implicitWidth: (body ? body.implicitWidth : 0) + inset * 2
    implicitHeight: (body ? body.implicitHeight : 0) + inset * 2

    // solid and highlight: a filled outline, with the role's border.
    Rectangle {
        anchors.fill: parent
        visible: !root.glass
        topLeftRadius: root.metrics.topLeft
        topRightRadius: root.metrics.topRight
        bottomRightRadius: root.metrics.bottomRight
        bottomLeftRadius: root.metrics.bottomLeft
        color: root.fill
        border.width: root.border
        border.color: root.stroke

        Behavior on color {
            ColorAnimation { duration: Design.Theme.t.durationFast }
        }
    }

    // glass: liquid glass refracting `backdrop`, on the same outline; its rim
    // is drawn in the shader and takes no layout space. loaded only for glass
    // so solid frames don't pay for a shader.
    Loader {
        anchors.fill: parent
        anchors.margins: -root.spec.spill
        active: root.glass && !root.grouped
        sourceComponent: LiquidGlass {
            metrics: root.metrics
            backdrop: root.backdrop
            tint: root.tint
            spec: root.spec
        }
    }

    // vibrant ink: samples the backdrop under the face once per placement.
    Loader {
        id: vibrantInk
        active: root.vibrant
        sourceComponent: VibrantInk {
            target: root
            backdrop: root.backdrop
            veil: root.spec.clearVeil
            lift: root.spec.clearLift
        }
    }

    Item {
        id: content
        anchors.fill: parent
        anchors.margins: root.inset
    }
}
