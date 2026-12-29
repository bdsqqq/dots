import QtQuick
MouseArea { property var rows; objectName: "workspaces"; implicitWidth: 100; implicitHeight: 28; property int taps: 0; onClicked: taps++ }
