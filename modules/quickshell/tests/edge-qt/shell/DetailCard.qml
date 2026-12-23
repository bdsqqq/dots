// a card as tall as the test says.
import QtQuick
Item {
    property var registry
    property string vertical
    property string scope
    property string holdKey
    property bool live
    property bool hosted
    property var asked
    property var ink
    property var outer
    property var openSettings
    property var more
    signal back()
    implicitHeight: registry ? registry.cardHeight : 0
}
