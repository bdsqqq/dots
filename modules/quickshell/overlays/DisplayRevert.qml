// DisplayRevert.qml
// "Keep this display setting?" after an orientation, scale or resolution
// change, or the built-in panel going off (verticals/displays.ts revertFor).
// one per screen; shows on the output the change touched and on niri's
// focused one, top centre, over everything, with Keep and Revert. its 15 s
// countdown and the undo live in the provider (DisplaysProvider.qml): this
// only draws and forwards the two buttons. Enter keeps, Esc reverts.
//
// a frozen glass face would capture an output mid-mode-change, so this is
// solid: legible no matter what the output shows.
//
// @prop prompt - registry.displaysPrompt: { output, label, … } or null
// @prop left - seconds until it reverts
// @prop focusedOutput - niri's focused output name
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
    property var prompt: null
    property int left: 0
    property string focusedOutput: ""
    // no screen is the affected or focused one (niri unknown, or the output
    // just went away): the first screen shows it, so it's never invisible.
    property bool fallback: false
    signal keep()
    signal revert()
    readonly property var ink: Design.Theme.t.glassInk

    readonly property bool mine: prompt !== null && screen !== null
        && (screen.name === prompt.output || screen.name === focusedOutput || fallback)

    visible: mine
    color: "transparent"
    anchors.top: true
    implicitWidth: card.width + 32
    implicitHeight: card.height + 48
    exclusionMode: ExclusionMode.Ignore
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-display-revert"
    WlrLayershell.keyboardFocus: mine ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.None

    Primitives.Frame {
        id: card
        anchors.horizontalCenter: parent.horizontalCenter
        y: 24
        width: 360
        height: column.implicitHeight + 32
        material: "solid"
        radius: 24
        padding: 16
        fill: "#E61C1C1E"
        stroke: Qt.rgba(1, 1, 1, 0.12)

        focus: root.mine
        Keys.onReturnPressed: root.keep()
        Keys.onEscapePressed: root.revert()

        ColumnLayout {
            id: column
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 16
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
                numeric: true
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
