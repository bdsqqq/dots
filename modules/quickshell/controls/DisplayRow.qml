// DisplayRow.qml
// one row of DisplaysList.qml: the display's name (and "off", "primary" or
// "no brightness control"), a chevron to its page, and under the name its
// brightness slider. off: a "Turn on" button instead (never asks).
//
// @prop registry - verticals/Registry.qml
// @prop row - displays.ts ListRow: { output, label, builtin, enabled, primary, brightness, percent, detail }
// @prop ink - the card's glass ink
// @signal opened(output) - the chevron (or the name)
// @signal invoked(id, op, input) - a write, run by the list through the registry

import QtQuick
import QtQuick.Layouts
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols

ColumnLayout {
    id: dr

    required property var registry
    property var row: null
    property var ink: Design.Theme.t.glassInk

    signal opened(string output)
    signal invoked(string id, string op, var input)

    readonly property bool on: dr.row !== null && dr.row.enabled
    readonly property bool backlight: dr.row !== null && dr.row.brightness === "backlight"
    readonly property var display: registry.stateOf("display")
    // the built-in's level from the display vertical; an external's from DDC (-1 unread).
    readonly property real level: dr.backlight ? (dr.display ? dr.display.percent / 100 : -1) : dr.row && dr.row.percent >= 0 ? dr.row.percent / 100 : -1
    readonly property bool sliding: dr.on && dr.row.brightness !== "none"

    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: 44
        spacing: Design.Theme.t.space2
        Symbols.Symbol {
            width: 20; height: 20
            name: "display"
            pointSize: 15
            color: dr.ink.fg
            opacity: dr.on ? 1 : 0.5
        }
        Primitives.T {
            ink: dr.ink
            text: dr.row ? dr.row.label : ""
            size: "body"
            elide: Text.ElideRight
            Layout.fillWidth: true
        }
        Primitives.T {
            visible: text !== ""
            ink: dr.ink
            text: dr.row ? (dr.on && dr.sliding && dr.level >= 0 ? Math.round(dr.level * 100) + "%" : dr.row.detail) : ""
            size: "footnote"
            tone: "muted"
            numeric: true
        }
        Rectangle {
            visible: !dr.on
            Layout.preferredWidth: 84
            Layout.preferredHeight: 32
            radius: 16
            color: onArea.pressed ? dr.ink.pressed : dr.ink.well
            border.width: 1
            border.color: dr.ink.line
            Accessible.role: Accessible.Button
            Accessible.name: "Turn on " + (dr.row ? dr.row.label : "")
            Primitives.T {
                anchors.centerIn: parent
                ink: dr.ink
                text: "Turn on"
                size: "footnote"
            }
            HoldArea {
                id: onArea
                anchors.fill: parent
                holdEnabled: false
                target: dr.row ? dr.row.output : ""
                onClicked: if (aimed && dr.row) dr.invoked("displays", "setEnabled", { output: dr.row.output, on: true })
            }
        }
        Item {
            Layout.preferredWidth: 44
            Layout.preferredHeight: 44
            Accessible.role: Accessible.Button
            Accessible.name: (dr.row ? dr.row.label : "") + " settings"
            Symbols.Symbol {
                anchors.centerIn: parent
                width: 14; height: 14
                name: "chevron.right"
                pointSize: 11
                color: dr.ink.muted
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: if (dr.row) dr.opened(dr.row.output)
            }
        }
    }
    Slider {
        visible: dr.sliding
        ink: dr.ink
        Layout.fillWidth: true
        Layout.preferredHeight: 44
        minimumValue: dr.backlight ? 0.03 : 0
        value: Math.max(0, dr.level)
        enabled: dr.level >= 0
        known: dr.level >= 0
        target: dr.row ? JSON.stringify([dr.row.output, dr.backlight]) : ""
        onChangeEnd: function(v) {
            if (!dr.row) return
            if (dr.backlight) dr.invoked("display", "setBrightness", Math.max(3, Math.round(v * 100)))
            else dr.invoked("displays", "setBrightness", { output: dr.row.output, percent: Math.round(v * 100) })
        }
    }
}
