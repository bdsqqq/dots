// DetailCard.qml
// one vertical's detail card (docs/CONTROLS.md, "hold any vertical → its one
// detail card"): a back row (≥44 back chevron, title, the vertical's glyph
// buttons when it has any, as in its tile, else its switch), its detail
// sections (Sections.qml), then a "{Title} settings…" footer once a settings
// route exists.
//
// every write goes through `registry.invoke`; a refusal (busy, needs a
// password…) shows on its row for a few seconds, a failed request until the
// card closes or another one finishes. while a vertical lists discoverable
// rows (wi-fi) the card holds discovery on; it releases on close.
//
// @prop registry - verticals/Registry.qml
// @prop vertical - the vertical id ("wifi", "sound", …)
// @prop ink - the card's ink (glass ink), @prop outer - its resolved metrics
// @prop backLabel - accessible name of the back button
// @prop hosted - drawn inside another vertical's card (Guests.qml): a 44px
//   header without the back chevron, and nothing goes back
// @prop asked - what asked for this card, a new object each time: a choice made
//   before it no longer closes the card
// @prop openSettings - optional function(id): shows "{Title} settings…" when set
// @prop more - optional { label, symbol }: a row below the sections that
//   leads to a related card (the display card's "Displays")
// @signal moreSelected - that row
// @signal back - the back chevron (or Esc via the host)

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

ColumnLayout {
    id: root

    required property var registry
    required property string vertical
    property var ink: Design.Theme.t.glassInk
    property var outer: null
    property string holdKey: "detail"
    property var openSettings: null
    property var more: null
    property bool hosted: false
    property var asked: null
    onAskedChanged: submitted = ""
    // a sub-page: displays' one-display page (a connector), "" for the whole vertical.
    property string scope: ""

    signal back()
    signal moreSelected()

    // { op, input, reason } of an immediate refusal, or null.
    property var note: null
    property string seen: ""
    readonly property var model: registry.detail(vertical, note, seen, scope)

    spacing: 0

    function run(action: var, choice: bool): void {
        if (!action) return
        // the failure this request replaces, read before dispatch: a driver
        // that fails synchronously records a new one that must still show.
        const prior = registry.failureFor(vertical)
        const r = registry.invoke(vertical, action.op, action.input)
        // verticals/registry.ts detailRun: a refusal (busy…) keeps an
        // accepted choice in flight, so it still returns once it applies.
        const o = registry.detailRun({ submitted: submitted, seen: seen }, action, choice, r, prior)
        submitted = o.submitted
        seen = o.seen
        note = o.note
        if (note !== null) noteClear.restart()
    }
    Timer {
        id: noteClear
        interval: 4000
        onTriggered: root.note = null
    }

    // discovery while this card is live and lists rows (wi-fi's scanner):
    // one hold, on the shown vertical, reconciled when the vertical changes
    // under a reused card (ipc), the card goes, or its radio comes back on
    // (a radio switched off drops every hold in the provider).
    property bool live: true
    property string heldVertical: ""
    // the key it was taken with: `holdKey` names the screen, which can be gone by the release.
    property string heldKey: ""
    readonly property string wantHold: live ? vertical : ""
    readonly property bool radioOn: model.toggle === null || model.toggle.on
    function reconcileHold(): void {
        if (heldVertical !== "" && (heldVertical !== wantHold || heldKey !== holdKey)) registry.hold(heldVertical, heldKey, false)
        if (wantHold !== "") registry.hold(wantHold, holdKey, true)
        heldVertical = wantHold
        heldKey = holdKey
    }
    onWantHoldChanged: reconcileHold()
    onRadioOnChanged: if (radioOn) reconcileHold()
    Component.onCompleted: reconcileHold()
    Component.onDestruction: if (heldVertical !== "") registry.hold(heldVertical, heldKey, false)
    // wi-fi's holds expire (two minutes): renew only that one, only while
    // held. nothing runs for the other verticals.
    Timer {
        interval: 60000
        repeat: true
        running: root.heldVertical === "wifi"
        onTriggered: root.registry.hold(root.heldVertical, root.heldKey, true)
    }

    // a single choice (an output, a power mode, a network) returns to the
    // previous level once its request applies; a failed one stays to say so.
    // only a live card goes back (registry.ts detailSettled): one collapsing
    // or waiting behind another slot's card would cancel the route queued
    // after it. read on book changes, outside any binding: clearing
    // `submitted` inside a binding's change handler re-entered it.
    property string submitted: ""
    function settleSubmitted(): void {
        if (submitted === "") return
        const r = JSON.parse(registry.status(submitted))
        const s = registry.detailSettled(r && r.phase ? r.phase : "", live)
        if (!s.clear) return
        submitted = ""
        if (s.back) back()
    }
    Connections {
        target: root.registry
        function onBookChanged() { Qt.callLater(root.settleSubmitted) }
    }
    // a reused card (ipc) starts clean for its new vertical.
    onVerticalChanged: {
        submitted = ""
        note = null
        noteClear.stop()
        seen = ""
    }

    // ── back row: chevron, title, the buttons or the switch.
    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: root.hosted ? 44 : 56
        spacing: Design.Theme.t.space2

        Item {
            id: backButton
            visible: !root.hosted
            Layout.preferredWidth: 44
            Layout.preferredHeight: 44
            Layout.leftMargin: -Design.Theme.t.space2
            Accessible.role: Accessible.Button
            Accessible.name: "back"
            Rectangle {
                anchors.centerIn: parent
                width: 36
                height: 36
                radius: 18
                color: backArea.pressed ? root.ink.pressed : backArea.containsMouse ? root.ink.hover : "transparent"
            }
            Symbols.Symbol {
                anchors.centerIn: parent
                width: 20
                height: 20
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
            text: root.model.title
            size: root.hosted ? "headline" : "title"
            elide: Text.ElideRight
            Layout.fillWidth: true
        }

        Row {
            visible: root.model.actions.length > 0
            Layout.rightMargin: -Design.Theme.t.space2
            Repeater {
                model: root.model.actions.length
                GlyphButton {
                    required property int index
                    act: root.model.actions[index] ?? null
                    ink: root.ink
                    holdEnabled: false
                    onCalled: function(action) { root.run(action, false) }
                }
            }
        }

        Switch {
            visible: root.model.toggle !== null
            ink: root.ink
            checked: root.model.toggle !== null && root.model.toggle.on
            disabled: root.model.toggle === null || root.model.toggle.busy
            target: root.model.toggle !== null ? root.model.toggle.target : ""
            onToggled: function(next) {
                const t = root.model.toggle
                if (t && next !== t.on) root.run(t.action, false)
            }
        }
    }

    Sections {
        Layout.fillWidth: true
        ink: root.ink
        outer: root.outer
        model: root.model
        onActivated: function(action) { root.run(action, true) }
        onRanged: function(key, fraction) { root.run(root.registry.rangeCall(root.vertical, key, fraction, root.scope), false) }
    }

    MenuItem {
        visible: root.more !== null
        Layout.fillWidth: true
        implicitHeight: 44
        ink: root.ink
        outer: root.outer
        symbol: root.more ? (root.more.symbol ?? "") : ""
        label: root.more ? root.more.label : ""
        onSelected: root.moreSelected()
    }

    // ── footer: "{Title} settings…", only with a settings route.
    Rectangle {
        visible: root.openSettings !== null
        Layout.fillWidth: true
        Layout.topMargin: Design.Theme.t.space1
        Layout.preferredHeight: 1
        color: root.ink.line
    }
    MenuItem {
        visible: root.openSettings !== null
        Layout.fillWidth: true
        implicitHeight: 44
        ink: root.ink
        outer: root.outer
        label: root.model.title + " settings…"
        onSelected: root.openSettings(root.vertical)
    }
    Item { visible: !root.hosted; Layout.preferredHeight: Design.Theme.t.space2 }
}
