import QtQuick
import Quickshell

Item {
    property var captureSource
    property rect captureRegion
    property rect frameRegion
    property bool live
    property int frameInterval
    property size sourceSize
    property int starts: 0
    property bool hasContent: false
    property int fallbacks: 0
    property bool parked: false
    property int requests: 0
    property real outputScale: 0

    onCaptureSourceChanged: {
        hasContent = false
        if (!captureSource) return
        // Changing the requested region later cannot change the protocol.
        starts++
        deliver()
    }
    function captureFrame(): void {
        if (parked) return
        requests++
        if (!captureRegion.width) fallbacks++
        deliver()
    }
    function deliver(): void {
        const rect = captureRegion.width ? captureRegion : captureSource
        const scale = outputScale || Quickshell.captureWindow.devicePixelRatio
        sourceSize = Qt.size(Math.round(rect.width * scale), Math.round(rect.height * scale))
        frameRegion = captureRegion
        hasContent = true
    }
}
