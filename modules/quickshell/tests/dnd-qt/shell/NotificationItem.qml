// a card of one flat colour, so a grab shows whether it paints.
import QtQuick
Rectangle {
    property var notification
    property string time
    property int groupSize
    property bool iconActive
    signal dismissed()
    signal activated()
    function settle(): void {}
    implicitHeight: 60
    color: "red"
}
