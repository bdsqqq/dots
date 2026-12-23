// Slot.qml
// a control center tile drawn from its vertical alone (docs/CONTROLS.md,
// "what a tap does"): whatever layout.json places that has no tile of its own
// in ControlCenter.qml. a disc, a pill or a card, all from one view model
// (verticals/registry.ts slotModel); no vertical is named here.
//
// - disc (1×1): the glyph; a tap toggles, or opens the detail without a toggle.
// - pill (2×1): glyph, title over summary. the body does what the glyph does,
//   unless there's also a range: then it opens the detail. trailing, the first
//   action, else a chevron to the detail.
// - card (4×1): title and summary open the detail; trailing, the vertical's
//   actions, else a switch and a chevron. with a range, the same as a 44px
//   header over a 44px track.
// holding any of them opens the detail and swallows the release (the areas
// between are the caller's: ControlCenter.qml). a toggle that asks first
// (vertical.ts `confirm`) opens it too: a tile has no room to ask.
//
// it sends nothing itself: the caller runs what it emits. the glass outline is
// the caller's to paint too (grouped).
//
// @prop registry - verticals/Registry.qml
// @prop vertical - the vertical's id; @prop family - "disc" | "pill" | "card"
// @prop live - the panel shows; hidden, the tile keeps its last view and
//   reads nothing
// @prop fault - a refusal or failure to show in place of the summary
// @readonly disclosure - the exposed item that opens the detail on a tap, or null
// @signal called(action) - { op, input } to run
// @signal ranged(fraction) - the slider let go
// @signal opened - open the detail; @signal held - the same, from a long press

import QtQuick
import QtQuick.Layouts
import "../controls" as Controls
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

Primitives.Frame {
    id: root

    required property var registry
    required property string vertical
    required property string family
    property string fault: ""
    property bool live: true

    readonly property var fresh: live ? registry.slot(vertical) : null
    // the last view drawn, for while the panel is hidden.
    property var kept: null
    onFreshChanged: if (fresh !== null) kept = fresh
    readonly property var view: fresh ?? kept ?? ({ title: vertical, summary: "", symbol: "", value: -1, ready: false, toggle: null, range: null, actions: [] })
    readonly property bool on: view.toggle !== null && view.toggle.on
    // live: the kept view of a toggle in flight never sees it settle.
    readonly property bool busy: live && view.toggle !== null && view.toggle.busy
    // what the toggle does, as text: a press that started on another does
    // nothing (HoldArea, RoundToggle and Switch `target`; Slider has one too).
    readonly property string aim: JSON.stringify(view.toggle)
    readonly property string line: fault !== "" ? fault : view.summary
    readonly property Item disclosure: body.item ? body.item.disclosure : null

    signal called(var action)
    signal ranged(real fraction)
    signal opened()
    signal held()

    function press(): void {
        const t = view.toggle
        if (t === null || t.asks) opened()
        else if (!t.busy) called(t.action)
    }

    material: "glass"
    grouped: true
    tint: "clear"
    padding: 0

    Accessible.role: Accessible.Grouping
    Accessible.name: view.title + (line !== "" ? ", " + line : "")

    Loader {
        id: body
        anchors.fill: parent
        sourceComponent: root.family === "disc" ? disc
            : root.family === "pill" ? pill
            : root.view.range !== null ? rangeCard : card
    }

    Component {
        id: disc
        Controls.RoundToggle {
            readonly property Item disclosure: null
            ink: root.ink
            label: root.view.title
            symbol: root.view.symbol
            checked: root.on
            pending: root.busy
            dimmed: !root.view.ready
            holdEnabled: true
            onHeld: root.held()
            target: root.aim
            onToggled: root.press()
        }
    }

    // glyph: a disc that toggles, or a bare symbol when nothing does.
    Component {
        id: glyph
        Item {
            // a pill's words need the room more than its disc does.
            implicitWidth: root.view.toggle === null ? 24 : root.family === "pill" ? 44 : 52
            implicitHeight: root.family === "pill" ? 44 : 52
            Controls.RoundToggle {
                visible: root.view.toggle !== null
                anchors.fill: parent
                ink: root.ink
                label: root.view.title
                symbol: root.view.symbol
                checked: root.on
                pending: root.busy
                holdEnabled: true
                onHeld: root.held()
                target: root.aim
                onToggled: root.press()
            }
            Symbols.Symbol {
                visible: root.view.toggle === null
                anchors.centerIn: parent
                width: 24; height: 24
                name: root.view.symbol
                value: root.view.value
                pointSize: 17
                color: root.ink.fg
            }
        }
    }

    // title over summary; a pill's title may take two lines.
    Component {
        id: words
        Column {
            Primitives.T {
                ink: root.ink
                text: root.view.title
                size: "headline"
                width: parent.width
                wrapMode: root.family === "pill" ? Text.WordWrap : Text.NoWrap
                maximumLineCount: root.family === "pill" ? 2 : 1
                elide: Text.ElideRight
            }
            Primitives.T {
                visible: root.line !== ""
                ink: root.ink
                text: root.line
                size: "footnote"
                tone: "muted"
                width: parent.width
                elide: Text.ElideRight
            }
        }
    }

    // one 44px action; its Loader sets `index`.
    Component {
        id: action
        Item {
            id: button
            readonly property var act: root.view.actions[parent ? parent.index : 0] ?? null
            readonly property bool usable: act !== null && act.enabled && !act.busy
            implicitWidth: 44
            implicitHeight: 44
            opacity: usable ? 1 : 0.4
            Accessible.role: Accessible.Button
            Accessible.name: act !== null ? act.label : ""
            Accessible.onPressAction: run()
            function run(): void { if (usable) root.called(act.action) }
            Rectangle {
                anchors.centerIn: parent
                width: 40; height: 40; radius: 20
                color: area.pressed && button.usable ? root.ink.pressed : area.containsMouse ? root.ink.hover : "transparent"
            }
            Symbols.Symbol {
                anchors.centerIn: parent
                width: 24; height: 24
                name: button.act !== null ? button.act.symbol : ""
                pointSize: 17
                color: root.ink.fg
            }
            // takes the tap even when it can't run it: what's under it (a
            // pill's toggle) isn't what was tapped.
            Controls.HoldArea {
                id: area
                anchors.fill: parent
                hoverEnabled: button.usable
                cursorShape: button.usable ? Qt.PointingHandCursor : Qt.ArrowCursor
                target: JSON.stringify([button.usable, button.act])
                onClicked: if (aimed) button.run()
                onHeld: root.held()
            }
        }
    }

    Component {
        id: chevron
        Item {
            implicitWidth: 44
            implicitHeight: 44
            Accessible.role: Accessible.Button
            Accessible.name: root.view.title + " details"
            Accessible.onPressAction: root.opened()
            Symbols.Symbol {
                anchors.centerIn: parent
                width: 14; height: 14
                name: "chevron.right"
                pointSize: 11
                color: root.ink.muted
            }
            Controls.HoldArea {
                anchors.fill: parent
                onClicked: root.opened()
                onHeld: root.held()
            }
        }
    }

    Component {
        id: pill
        Item {
            readonly property Item disclosure: pillChevron.visible ? pillChevron : null
            Controls.HoldArea {
                anchors.fill: parent
                target: root.aim
                onClicked: if (!aimed) return; else if (root.view.toggle !== null && root.view.range !== null) root.opened(); else root.press()
                onHeld: root.held()
            }
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: root.view.toggle !== null ? Design.Theme.t.space3 : Design.Theme.t.space4
                spacing: 0
                Loader { sourceComponent: glyph; Layout.rightMargin: Design.Theme.t.space2 }
                Loader { sourceComponent: words; Layout.fillWidth: true }
                Loader {
                    readonly property int index: 0
                    visible: active
                    active: root.view.actions.length > 0
                    sourceComponent: action
                }
                Loader {
                    id: pillChevron
                    visible: root.view.actions.length === 0
                    sourceComponent: chevron
                }
            }
        }
    }

    Component {
        id: card
        Item {
            readonly property Item disclosure: cardWords
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: Design.Theme.t.space4
                anchors.rightMargin: Design.Theme.t.space2
                spacing: Design.Theme.t.space2
                // with actions the switch has no room: the glyph toggles.
                Loader {
                    visible: active
                    active: root.view.actions.length > 0 || root.view.toggle === null
                    sourceComponent: glyph
                }
                Symbols.Symbol {
                    visible: root.view.actions.length === 0 && root.view.toggle !== null
                    Layout.preferredWidth: 24
                    Layout.preferredHeight: 24
                    name: root.view.symbol
                    value: root.view.value
                    pointSize: 17
                    color: root.ink.fg
                }
                Item {
                    id: cardWords
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Loader {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        sourceComponent: words
                    }
                    Controls.HoldArea {
                        anchors.fill: parent
                        onClicked: root.opened()
                        onHeld: root.held()
                    }
                }
                Repeater {
                    model: root.view.actions.length
                    Loader {
                        required property int index
                        sourceComponent: action
                    }
                }
                Controls.Switch {
                    visible: root.view.actions.length === 0 && root.view.toggle !== null
                    ink: root.ink
                    checked: root.on
                    disabled: root.busy
                    holdEnabled: true
                    onHeld: root.held()
                    target: root.aim
                    onToggled: root.press()
                }
                Loader {
                    visible: root.view.actions.length === 0
                    sourceComponent: chevron
                }
            }
        }
    }

    Component {
        id: rangeCard
        Item {
            readonly property Item disclosure: headerArea
            // under the header's children, so its switch and actions keep theirs.
            Controls.HoldArea {
                id: headerArea
                width: parent.width
                height: 44
                onClicked: root.opened()
                onHeld: root.held()
            }
            ColumnLayout {
                anchors.fill: parent
                anchors.leftMargin: Design.Theme.t.space4
                anchors.rightMargin: Design.Theme.t.space4
                spacing: 0
                Controls.CardHeader {
                    ink: root.ink
                    rowHeight: 44
                    symbol: root.view.symbol
                    symbolValue: root.view.value
                    title: root.view.title
                    detail: root.line
                    Repeater {
                        model: root.view.actions.length
                        Loader {
                            required property int index
                            sourceComponent: action
                        }
                    }
                    Controls.Switch {
                        visible: root.view.actions.length === 0 && root.view.toggle !== null
                        ink: root.ink
                        checked: root.on
                        disabled: root.busy
                        holdEnabled: true
                        onHeld: root.held()
                        target: root.aim
                        onToggled: root.press()
                    }
                    Loader { sourceComponent: chevron }
                }
                Controls.Slider {
                    readonly property var range: root.view.range ?? ({ percent: 0, min: 0, max: 100, target: "" })
                    ink: root.ink
                    Layout.fillWidth: true
                    Layout.preferredHeight: 44
                    value: (range.percent - range.min) / Math.max(1, range.max - range.min)
                    target: range.target
                    holdEnabled: true
                    onHeld: root.held()
                    onChangeEnd: function(val) { root.ranged(val) }
                }
            }
        }
    }
}
