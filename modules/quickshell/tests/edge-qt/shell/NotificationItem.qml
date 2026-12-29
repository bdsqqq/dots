import QtQuick
Item { implicitHeight: 72; property var notification; property string time; property int groupSize; property bool iconActive; signal dismissed(); signal activated(); function settle(): void {} }
