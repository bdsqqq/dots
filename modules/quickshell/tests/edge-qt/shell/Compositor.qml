pragma Singleton
import QtQml
QtObject {
    property bool liveCapture: true
    property bool feedbackLive: liveCapture
    property bool probed: true
    property bool regionCapture: false
    readonly property GlassScales scales: GlassScales {}
}
