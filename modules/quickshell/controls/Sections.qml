// Sections.qml
// a vertical's detail sections, rendered from the plain view model
// verticals/registry.ts `detailOf` builds: status rows, choice rows (checkmark
// on the current one), button rows and range rows (the shared Slider). every
// row is 44px; a toggle asking first ("Turn off Built-in?") grows to show
// its question, a destructive button and Cancel. it never invokes anything itself: rows emit intents and the
// caller (DetailCard) runs them through the registry.
//
// loading, unavailable, empty and a note (a refusal or failure with no row
// to sit on) each read differently, never as an empty list.
//
// @prop model - registry.ts Detail: { status, reason, note, sections, empty }
// @prop ink - the card's Frame.ink (light glass ink)
// @prop outer - the card's resolved metrics, for row highlights
// @signal activated(action) - a choice or button row: { op, input }
// @signal ranged(key, fraction) - a range row released at 0..1

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

ColumnLayout {
    id: root

    property var model: null
    property var ink: Design.Theme.t.glassInk
    property var outer: null

    signal activated(var action)
    signal ranged(string key, real fraction)

    readonly property string status: model ? model.status : "loading"
    // the `aim` of the row whose inline confirmation is open; "" none. one at a
    // time. rows stay while what they stand for changes under them (`sectionList`
    // below; a reused card turned to another vertical, a display unplugged), so a
    // question goes for good once no row asks for exactly its action, and a press
    // runs only what it began on.
    property string asking: ""
    function aimOf(action: var): string { return JSON.stringify([model ? model.id ?? "" : "", action]) }
    onSectionListChanged: {
        if (asking !== "" && !sectionList.some(s => s.rows.some(r => r.confirm && aimOf(r.action) === asking))) asking = ""
    }
    // folded sections opened by the user, by their first row's key; a pick
    // inside one folds it again.
    property var unfolded: ({})
    function setFold(key: string, open: bool): void {
        const next = Object.assign({}, unfolded)
        if (open) next[key] = true
        else delete next[key]
        unfolded = next
    }
    spacing: 0

    // one muted line for every non-list state; same height as a row.
    component Line: Primitives.T {
        ink: root.ink
        size: "footnote"
        tone: "muted"
        wrapMode: Text.Wrap
        Layout.fillWidth: true
        Layout.preferredHeight: 44
        verticalAlignment: Text.AlignVCenter
    }

    Line {
        visible: root.status === "loading"
        text: "loading…"
    }
    Line {
        visible: root.status === "unavailable"
        text: "unavailable" + (root.model && root.model.reason ? " · " + root.model.reason : "")
    }
    Line {
        visible: root.status === "ready" && !!root.model && root.model.empty === "empty"
        text: "nothing here yet"
    }
    Line {
        visible: !!root.model && root.model.note !== ""
        text: root.model ? root.model.note : ""
    }

    // counts, not arrays: a readback (a confirmed volume) rebuilds the
    // model's arrays, and an array model would recreate every delegate,
    // dropping a drag in progress. delegates read their row by index, so
    // they stay and only their bindings update; a count change rebuilds.
    readonly property var sectionList: status === "ready" && model ? model.sections : []
    Repeater {
        model: root.sectionList.length

        ColumnLayout {
            id: section
            required property int index
            readonly property var modelData: root.sectionList[index] ?? { title: "", rows: [] }
            // a folded section (resolution, refresh rate) draws one row,
            // "Title   current ›", until tapped open.
            readonly property string foldKey: modelData.rows.length > 0 ? modelData.rows[0].key : ""
            readonly property bool folded: !!modelData.fold && !root.unfolded[foldKey]
            Layout.fillWidth: true
            spacing: 0

            MenuItem {
                visible: !!section.modelData.fold
                Layout.fillWidth: true
                Layout.preferredHeight: 44
                ink: root.ink
                outer: root.outer
                label: section.modelData.title
                detail: section.folded ? (section.modelData.summary ?? "") : ""
                symbol: section.folded ? "chevron.right" : ""
                Accessible.name: section.modelData.title + (section.folded ? ", " + (section.modelData.summary ?? "") + ", collapsed" : ", expanded")
                onSelected: root.setFold(section.foldKey, section.folded)
            }

            Primitives.T {
                visible: section.modelData.title.length > 0 && !section.modelData.fold
                ink: root.ink
                text: section.modelData.title
                size: "footnote"
                tone: "muted"
                elide: Text.ElideRight
                Layout.fillWidth: true
                Layout.preferredHeight: 28
                verticalAlignment: Text.AlignBottom
            }

            Repeater {
                model: section.modelData.rows.length

                Loader {
                    id: rowLoader
                    required property int index
                    readonly property var modelData: section.modelData.rows[index] ?? { kind: "status", key: "", label: "", detail: "" }
                    // another row, not a change of this one: drawn afresh.
                    readonly property string subject: JSON.stringify([root.model ? root.model.id ?? "" : "", modelData.key])
                    property bool made: false
                    Component.onCompleted: made = true
                    onSubjectChanged: if (made) { active = false; active = true }
                    Layout.fillWidth: true
                    visible: !section.folded
                    readonly property string aim: root.aimOf(modelData.action)
                    readonly property bool askingHere: root.asking !== "" && root.asking === aim && !!modelData.confirm
                    Layout.preferredHeight: section.folded ? 0 : askingHere ? 44 + (modelData.confirm.detail !== "" ? 92 : 72) : 44
                    sourceComponent: modelData.kind === "range" ? rangeRow
                        : modelData.kind === "status" ? statusRow
                        : modelData.kind === "toggle" ? toggleRow
                        : modelData.kind === "segments" ? segmentsRow : pickRow

                    Component {
                        id: pickRow
                        Item {
                            // MenuItem with a checkmark column: choice rows
                            // reserve it so labels line up; buttons don't.
                            MenuItem {
                                id: item
                                anchors.fill: parent
                                ink: root.ink
                                outer: root.outer
                                label: rowLoader.modelData.label
                                detail: rowLoader.modelData.detail
                                // refs/11: the current row gets a checkmark,
                                // not a filled highlight.
                                checked: false
                                symbol: rowLoader.modelData.symbol
                                symbolValue: rowLoader.modelData.value
                                opacity: rowLoader.modelData.busy ? 0.6 : 1
                                target: rowLoader.aim
                                anchors.leftMargin: rowLoader.modelData.kind === "choice" ? 24 : 0
                                onSelected: {
                                    if (rowLoader.modelData.busy) return
                                    if (section.modelData.fold) root.setFold(section.foldKey, false)
                                    root.activated(rowLoader.modelData.action)
                                }
                            }
                            Primitives.T {
                                visible: rowLoader.modelData.kind === "choice" && rowLoader.modelData.checked
                                ink: root.ink
                                text: "✓"
                                size: "headline"
                                width: 24
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }
                    }

                    // label (and its note) left, a switch right; the switch
                        // asks for the other state, the vertical checks it.
                        Component {
                            id: toggleRow
                            ColumnLayout {
                            spacing: 0
                            RowLayout {
                                Layout.fillWidth: true
                                Layout.preferredHeight: 44
                                spacing: Design.Theme.t.space2
                                opacity: rowLoader.modelData.busy ? 0.6 : 1
                                Primitives.T {
                                    ink: root.ink
                                    text: rowLoader.modelData.label
                                    size: "body"
                                    elide: Text.ElideRight
                                    Layout.fillWidth: true
                                }
                                Primitives.T {
                                    visible: text !== ""
                                    ink: root.ink
                                    text: rowLoader.modelData.detail
                                    size: "footnote"
                                    tone: "muted"
                                }
                                Switch {
                                    ink: root.ink
                                    // held on while its question is open: nothing changed yet.
                                    checked: rowLoader.modelData.checked
                                    disabled: rowLoader.modelData.busy
                                    target: rowLoader.aim
                                    onToggled: function(next) {
                                        if (next === rowLoader.modelData.checked) return
                                        if (rowLoader.modelData.confirm) root.asking = rowLoader.askingHere ? "" : rowLoader.aim
                                        else root.activated(rowLoader.modelData.action)
                                    }
                                }
                            }
                            // the question, like the launcher's confirm step:
                            // what happens, how to undo it, a destructive
                            // button and a way out.
                            ColumnLayout {
                                visible: rowLoader.askingHere
                                Layout.fillWidth: true
                                spacing: 2
                                Primitives.T {
                                    ink: root.ink
                                    text: rowLoader.modelData.confirm ? rowLoader.modelData.confirm.title : ""
                                    size: "headline"
                                    Layout.fillWidth: true
                                    elide: Text.ElideRight
                                }
                                Primitives.T {
                                    visible: text !== ""
                                    ink: root.ink
                                    text: rowLoader.modelData.confirm ? rowLoader.modelData.confirm.detail : ""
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
                                        onPicked: root.asking = ""
                                    }
                                    ConfirmButton {
                                        ink: root.ink
                                        label: rowLoader.modelData.confirm ? rowLoader.modelData.confirm.action : ""
                                        destructive: true
                                        target: rowLoader.aim
                                        onPicked: {
                                            root.asking = ""
                                            root.activated(rowLoader.modelData.action)
                                        }
                                    }
                                }
                            }
                            }
                        }

                        // a short single choice: label left, one segment per
                        // option, the current one filled.
                        Component {
                            id: segmentsRow
                            RowLayout {
                                id: seg
                                spacing: Design.Theme.t.space2
                                readonly property var options: rowLoader.modelData.options ?? []
                                Primitives.T {
                                    ink: root.ink
                                    text: rowLoader.modelData.detail !== "" ? rowLoader.modelData.detail : rowLoader.modelData.label
                                    size: "body"
                                    tone: rowLoader.modelData.error ? "muted" : "fg"
                                    elide: Text.ElideRight
                                    Layout.preferredWidth: 92
                                }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 32
                                    radius: 16
                                    color: root.ink.well
                                    border.width: 1
                                    border.color: root.ink.line
                                    Row {
                                        anchors.fill: parent
                                        anchors.margins: 2
                                        Repeater {
                                            model: seg.options.length
                                            Item {
                                                id: option
                                                required property int index
                                                readonly property var o: seg.options[index] ?? { label: "", checked: false, busy: false, action: null }
                                                width: parent.width / Math.max(1, seg.options.length)
                                                height: parent.height
                                                Accessible.role: Accessible.RadioButton
                                                Accessible.name: rowLoader.modelData.label + " " + o.label
                                                Accessible.checked: o.checked
                                                Rectangle {
                                                    anchors.fill: parent
                                                    radius: 14
                                                    color: option.o.checked ? root.ink.fill : optionArea.pressed ? root.ink.pressed : "transparent"
                                                    opacity: option.o.busy ? 0.6 : 1
                                                }
                                                Primitives.T {
                                                    visible: !option.o.symbol
                                                    anchors.centerIn: parent
                                                    ink: root.ink
                                                    text: option.o.label
                                                    size: "footnote"
                                                    tabular: true
                                                }
                                                // a glyph instead of the label (orientation: the
                                                // display turned the way it would be).
                                                Symbols.Symbol {
                                                    visible: !!option.o.symbol
                                                    anchors.centerIn: parent
                                                    name: option.o.symbol ?? ""
                                                    pointSize: 15
                                                    color: root.ink.fg
                                                    rotation: option.o.symbolRotation ?? 0
                                                }
                                                HoldArea {
                                                    id: optionArea
                                                    holdEnabled: false
                                                    target: root.aimOf(option.o.action)
                                                    anchors.fill: parent
                                                    // 44 tall: the row, not just the pill.
                                                    anchors.topMargin: -6
                                                    anchors.bottomMargin: -6
                                                    onClicked: if (aimed && (!option.o.checked || option.o.again) && !option.o.busy && option.o.action) root.activated(option.o.action)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                    Component {
                        id: statusRow
                        RowLayout {
                            spacing: Design.Theme.t.space2
                            Primitives.T {
                                visible: text !== ""
                                ink: root.ink
                                text: rowLoader.modelData.label
                                size: "headline"
                                // a level ("64%") in fixed-width digits, a name (a track) in the text face.
                                numeric: /^\d+%$/.test(text)
                                elide: Text.ElideRight
                                Layout.maximumWidth: parent.width * (rowLoader.modelData.detail !== "" ? 0.65 : 1)
                            }
                            Primitives.T {
                                ink: root.ink
                                text: rowLoader.modelData.detail
                                size: "footnote"
                                tone: "muted"
                                elide: Text.ElideRight
                                // without a label it's a sentence, not a value.
                                horizontalAlignment: rowLoader.modelData.label === "" ? Text.AlignLeft : Text.AlignRight
                                Layout.fillWidth: true
                            }
                        }
                    }

                    Component {
                        id: rangeRow
                        RowLayout {
                            spacing: Design.Theme.t.space3
                            readonly property var r: rowLoader.modelData.range
                            Slider {
                                ink: root.ink
                                Layout.fillWidth: true
                                Layout.preferredHeight: 44
                                value: parent.r.max > parent.r.min ? (parent.r.percent - parent.r.min) / (parent.r.max - parent.r.min) : 0
                                target: parent.r.target
                                onChangeEnd: function(v) { root.ranged(rowLoader.modelData.key, v) }
                            }
                            Primitives.T {
                                ink: root.ink
                                text: rowLoader.modelData.detail
                                size: "footnote"
                                tone: "muted"
                                numeric: true
                                horizontalAlignment: Text.AlignRight
                                Layout.preferredWidth: 48
                            }
                        }
                    }
                }
            }
        }
    }
}
