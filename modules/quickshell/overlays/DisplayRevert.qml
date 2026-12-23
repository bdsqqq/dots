// DisplayRevert.qml
// "Keep this display setting?" after an orientation, scale or resolution
// change, or the built-in panel going off (verticals/displays.ts revertFor).
// one per screen; shows on the output the change touched and on niri's
// focused one, top centre, over everything, with Keep and Revert. its 15 s
// countdown and the undo live in the provider (DisplaysProvider.qml): this
// only draws and forwards the two buttons. Enter keeps, Esc reverts.
//
// floating, off the bezel: clear glass with light ink, like the volume osd
// (OsdVolume.qml). the backdrop is captured live, so an output that changes
// mode or rotates under it refracts the new picture on the next frame; it
// shares the osd host's layer namespace, which niri already hides from
// capture (../../niri/home.nix, primitives/niri.ts glassNamespaces), so
// the glass never refracts itself. frozen (no hide rule) it's one frame per
// showing, black if none lands, as every glass surface.
//
// keyboard: exactly one prompt owns it (`owner`, chosen in shell.qml: the
// affected output's, else the focused one's, else the fallback) and grabs
// it exclusively; the control center drops to on-demand meanwhile, so
// Enter/Esc always reach this. the others draw, pointer only.
//
// @prop prompt - registry.displaysPrompt: { output, label, … } or null
// @prop left - seconds until it reverts
// @prop outputName - this screen's output name (shell.qml's modelData.name)
// @prop focusedOutput - niri's focused output name
// @prop owner - this screen's prompt takes the keyboard
// @prop claims - read-only: what it takes, as rects on the output (../primitives/Cover.qml)
// @signal keep(), @signal revert()

import Quickshell
import Quickshell.Wayland
import QtQuick
import QtQuick.Layouts

import "../design" as Design
import "../controls" as Controls
import "../primitives" as Primitives
import "../symbols" as Symbols

PanelWindow {
    id: root

    required screen
    // read from the Variants model, not `screen.name`: `visible` follows
    // `mine`, and mapping the window re-assigns `screen`, which re-entered
    // `mine` mid-evaluation (a binding loop on every prompt).
    required property string outputName
    property var prompt: null
    property int left: 0
    property string focusedOutput: ""
    // no screen is the affected or focused one (niri unknown, or the output
    // just went away): the first screen shows it, so it's never invisible.
    property bool fallback: false
    property bool owner: false
    signal keep()
    signal revert()
    readonly property var ink: card.ink

    readonly property bool mine: prompt !== null
        && (outputName === prompt.output || outputName === focusedOutput || fallback)

    visible: mine
    color: "transparent"
    anchors.top: true
    implicitWidth: card.width + spill * 2
    implicitHeight: card.y + card.height + spill
    exclusionMode: ExclusionMode.Ignore
    WlrLayershell.layer: WlrLayer.Overlay
    // the osd host's namespace: niri's hide-from-capture rule covers it.
    WlrLayershell.namespace: "quickshell-overlay-host"
    WlrLayershell.keyboardFocus: mine && owner ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None

    readonly property real spill: Design.Theme.t.liquidGlass.spill

    // taps only on the card, and none until its glass shows.
    mask: Region { item: backdrop.revealed ? card : nothing }
    readonly property var claims: visible && backdrop.revealed
        ? [{ x: backdrop.outputOrigin.x + card.x, y: card.y, width: card.width, height: card.height }] : []
    Item {
        id: nothing
        width: 0
        height: 0
    }

    // anchored top, centred: its origin on the output.
    Primitives.GlassBackdrop {
        id: backdrop
        screen: root.screen
        mapped: root.visible
        outputOrigin: Qt.point(root.screen ? (root.screen.width - root.width) / 2 : 0, 0)
    }

    Primitives.Frame {
        id: card
        x: root.spill
        y: Design.Theme.t.space6
        width: 360
        height: column.implicitHeight + inset * 2
        material: "glass"
        tint: "clear"
        backdrop: backdrop.texture
        radius: 24
        padding: 16
        // hidden, not invisible, until the backdrop lands.
        opacity: backdrop.revealed ? 1 : 0

        focus: root.mine && root.owner
        // a key still held from what asked for the change is no answer to it.
        Keys.onReturnPressed: function(event) { if (!event.isAutoRepeat) root.keep() }
        Keys.onEnterPressed: function(event) { if (!event.isAutoRepeat) root.keep() }
        Keys.onEscapePressed: root.revert()

        ColumnLayout {
            id: column
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            spacing: Design.Theme.t.space2

            RowLayout {
                spacing: Design.Theme.t.space2
                Symbols.Symbol {
                    Layout.preferredWidth: 22
                    Layout.preferredHeight: 22
                    name: "display"
                    pointSize: 16
                    color: root.ink.fg
                }
                Primitives.T {
                    ink: root.ink
                    text: "Keep this display setting?"
                    size: "headline"
                    Layout.fillWidth: true
                }
            }
            Primitives.T {
                ink: root.ink
                text: (root.prompt ? root.prompt.label + " · " : "") + "reverting in " + root.left + " s"
                size: "footnote"
                tone: "muted"
                tabular: true
                Layout.fillWidth: true
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.topMargin: Design.Theme.t.space1
                spacing: Design.Theme.t.space2
                Item { Layout.fillWidth: true }
                Controls.Button {
                    variant: "tertiary"
                    ink: root.ink
                    text: "Revert"
                    onClicked: root.revert()
                }
                Controls.Button {
                    variant: "primary"
                    text: "Keep"
                    onClicked: root.keep()
                }
            }
        }
    }
}
