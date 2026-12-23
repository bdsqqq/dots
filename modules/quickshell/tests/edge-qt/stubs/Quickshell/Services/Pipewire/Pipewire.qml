pragma Singleton
import QtQml
QtObject {
    property var defaultAudioSink: null
    property QtObject nodes: QtObject { property var values: [] }
}
