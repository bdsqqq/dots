import QtQuick
import Quickshell

ShellRoot {
    FloatingWindow {
        id: window
        visible: true
        title: Quickshell.env("EDGE_TITLE") ?? ""
        color: title === "witness" ? "#1b2838" : "#c05030"

        // a black letterbox above the dark game. the launcher's outline
        // has to show even when its black fill disappears.
        Rectangle {
            visible: window.title === "witness"
            width: parent.width
            height: 150
            color: "black"
        }

        // only the fullscreen witness reports its own events. a synthetic
        // click or a focus change can't stand in for delivery to the app.
        MultiPointTouchArea {
            anchors.fill: parent
            enabled: window.title === "witness"
            mouseEnabled: false
            function record(kind, points) {
                for (const p of points)
                    console.info("vm-touch", JSON.stringify({ kind, id: p.pointId, x: p.x / width, y: p.y / height }))
            }
            onPressed: points => record("down", points)
            onUpdated: points => record("move", points)
            onReleased: points => record("up", points)
            onCanceled: points => record("cancel", points)
        }
    }
}
