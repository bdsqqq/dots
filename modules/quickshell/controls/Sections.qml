// Sections.qml
// a vertical's detail sections, rendered from the plain view model
// verticals/registry.ts `detailOf` builds: status rows, choice rows (checkmark
// on the current one), button rows and range rows (the shared Slider). every
// row is 44px. it never invokes anything itself: rows emit intents and the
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
            Layout.fillWidth: true
            spacing: 0

            Primitives.T {
                visible: section.modelData.title.length > 0
                ink: root.ink
                text: section.modelData.title
                size: "footnote"
                tone: "muted"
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
                    Layout.fillWidth: true
                    Layout.preferredHeight: 44
                    sourceComponent: modelData.kind === "range" ? rangeRow
                        : modelData.kind === "status" ? statusRow : pickRow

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
                                anchors.leftMargin: rowLoader.modelData.kind === "choice" ? 24 : 0
                                onSelected: if (!rowLoader.modelData.busy) root.activated(rowLoader.modelData.action)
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

                    Component {
                        id: statusRow
                        RowLayout {
                            spacing: Design.Theme.t.space2
                            Primitives.T {
                                ink: root.ink
                                text: rowLoader.modelData.label
                                size: "headline"
                                numeric: true
                            }
                            Primitives.T {
                                ink: root.ink
                                text: rowLoader.modelData.detail
                                size: "footnote"
                                tone: "muted"
                                elide: Text.ElideRight
                                horizontalAlignment: Text.AlignRight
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
