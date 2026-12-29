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
    readonly property bool hasContent: !!captureSource

    onCaptureSourceChanged: {
        if (!captureSource) return
        // Changing the requested region later cannot change the protocol.
        starts++
        frameRegion = captureRegion
        const rect = frameRegion.width ? frameRegion : captureSource
        const dpr = Quickshell.screen.devicePixelRatio
        sourceSize = Qt.size(Math.round(rect.width * dpr), Math.round(rect.height * dpr))
    }
}
