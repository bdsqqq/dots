import QtQuick
MouseArea { property var niriState; objectName: "workspaces"; implicitWidth: 100; implicitHeight: 28; property int taps: 0; onClicked: taps++ }
