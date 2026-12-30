// DisplaysList.qml
// the "Displays" card the brightness tile opens (verticals/displays.ts
// listRows): one row per connected display, its name and a brightness slider
// right there (displays.setBrightness, whichever it is), or "no brightness
// control" muted. a chevron pushes that display's page. a display that's off
// shows "off" and a quick "Turn on" (never asks). with two or more, a
// "Swap displays" row; it asks first when it would turn the built-in off.
// an "Auto-brightness" switch with a light sensor (verticals/ambient.ts).
//
// @prop registry - verticals/Registry.qml
// @prop ink - the card's glass ink; @prop outer - its resolved metrics
// @prop holdKey - what it holds the display vertical under, another for each card
// @signal back - the back chevron
// @signal opened(output) - a row's chevron: that display's page

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

ColumnLayout {
    id: root

    required property var registry
    property var ink: Design.Theme.t.glassInk
    property var outer: null
    property string holdKey: "displays-list"

    signal back()
    signal opened(string output)

    readonly property var rows: registry.displaysList
    readonly property var display: registry.stateOf("display")
    // the swap's question, open while non-null and what a swap would still ask.
    property var asking: null
    readonly property string wouldAsk: JSON.stringify(registry.displaysSwapConfirm ?? null)
    onWouldAskChanged: if (asking !== null && JSON.stringify(asking) !== wouldAsk) asking = null
    property string note: ""
    // the displays request this card sent last: its later failure shows like a
    // refusal (registry.ts gridText). auto-brightness says its own beside its switch.
    property string mine: ""
    readonly property string noteText: registry.gridText("displays", mine, note)
    Timer { id: noteClear; interval: 4000; onTriggered: root.note = "" }

    function invoke(id: string, op: string, input: var): void {
        const r = registry.invoke(id, op, input)
        note = r && r.error ? registry.failText(id, op, r.error) : ""
        if (r && r.accepted) mine = id === "displays" ? r.accepted : ""
        if (note !== "") noteClear.restart()
    }

    spacing: 0
    Component.onCompleted: {
        registry.displaysRefreshDdc()
        registry.hold("display", holdKey, true)
    }
    Component.onDestruction: registry.hold("display", holdKey, false)

    // ── back row
    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: 56
        spacing: Design.Theme.t.space2
        Item {
            Layout.preferredWidth: 44
            Layout.preferredHeight: 44
            Layout.leftMargin: -Design.Theme.t.space2
            Accessible.role: Accessible.Button
            Accessible.name: "back"
            Rectangle {
                anchors.centerIn: parent
                width: 36; height: 36; radius: 18
                color: backArea.pressed ? root.ink.pressed : backArea.containsMouse ? root.ink.hover : "transparent"
            }
            Symbols.Symbol {
                anchors.centerIn: parent
                width: 20; height: 20
                name: "chevron.left"
                pointSize: 15
                color: root.ink.fg
            }
            MouseArea {
                id: backArea
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.back()
            }
        }
        Primitives.T {
            ink: root.ink
            text: "Displays"
            size: "title"
            Layout.fillWidth: true
        }
    }

    Primitives.T {
        visible: root.rows.length === 0
        ink: root.ink
        text: "loading…"
        size: "footnote"
        tone: "muted"
        Layout.preferredHeight: 44
        verticalAlignment: Text.AlignVCenter
    }

    // ── one row per display
    Repeater {
        model: root.rows.length
        DisplayRow {
            required property int index
            Layout.fillWidth: true
            ink: root.ink
            registry: root.registry
            row: root.rows[index] ?? null
            // the page its card grows out of it for (../ControlCenter.qml `push`).
            readonly property string opens: row ? "displays:" + row.output : ""
            onOpened: function(output) { root.opened(output) }
            onInvoked: function(id, op, input) { root.invoke(id, op, input) }
        }
    }

    // ── auto-brightness: the built-in's
    RowLayout {
        id: autoRow
        readonly property var auto: root.display ? root.display.auto : null
        readonly property bool busy: auto !== null && auto.busy
        visible: auto !== null
        Layout.fillWidth: true
        Layout.preferredHeight: 44
        spacing: Design.Theme.t.space2
        opacity: busy ? 0.6 : 1
        Primitives.T {
            ink: root.ink
            text: "Auto-brightness"
            size: "body"
        }
        Primitives.T {
            ink: root.ink
            text: autoRow.auto ? root.registry.displayAutoNote(autoRow.auto) : ""
            size: "footnote"
            tone: "muted"
            elide: Text.ElideRight
            horizontalAlignment: Text.AlignRight
            Layout.fillWidth: true
        }
        Switch {
            ink: root.ink
            checked: autoRow.auto !== null && autoRow.auto.on
            disabled: autoRow.busy
            target: String(checked)
            onToggled: next => { if (autoRow.auto && next !== autoRow.auto.on) root.invoke("display", "setAuto", next) }
        }
    }

    // ── swap
    MenuItem {
        visible: root.rows.length >= 2 && root.asking === null
        Layout.fillWidth: true
        implicitHeight: 44
        ink: root.ink
        outer: root.outer
        label: "Swap displays"
        symbol: "arrow.left.arrow.right"
        onSelected: {
            const q = root.registry.displaysSwapConfirm
            if (q) root.asking = q
            else root.invoke("displays", "swap", null)
        }
    }
    ColumnLayout {
        visible: root.asking !== null
        Layout.fillWidth: true
        spacing: 2
        Primitives.T {
            ink: root.ink
            text: root.asking ? root.asking.title : ""
            size: "headline"
            Layout.fillWidth: true
            elide: Text.ElideRight
        }
        Primitives.T {
            visible: text !== ""
            ink: root.ink
            text: root.asking ? root.asking.detail : ""
            size: "footnote"
            tone: "muted"
            Layout.fillWidth: true
            wrapMode: Text.Wrap
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: 6
            spacing: Design.Theme.t.space2
            ConfirmButton {
                ink: root.ink
                label: "Cancel"
                onPicked: root.asking = null
            }
            ConfirmButton {
                ink: root.ink
                label: root.asking ? root.asking.action : ""
                destructive: true
                target: root.wouldAsk
                onPicked: {
                    root.asking = null
                    root.invoke("displays", "swap", null)
                }
            }
        }
    }

    Primitives.T {
        visible: root.noteText !== ""
        ink: root.ink
        text: root.noteText
        size: "footnote"
        tone: "muted"
        Layout.fillWidth: true
        Layout.preferredHeight: 28
        verticalAlignment: Text.AlignVCenter
    }
    Item { Layout.preferredHeight: Design.Theme.t.space2 }
}
