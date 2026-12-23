// a tile that only draws; the real one reads the machine.
import QtQuick
import "primitives" as Primitives
Item {
    property alias frame: frame
    property bool expanded: false
    property bool driver: false
    property var supplied
    property var registry
    property bool open: false
    property bool holdEnabled: false
    property Item trigger: frame
    property Item header: frame
    signal toggled(bool next)
    signal held()
    signal disclosed()
    Primitives.Frame { id: frame; anchors.fill: parent; material: "glass"; grouped: true }
}
