pragma Singleton
import QtQuick
QtObject { property bool ready: true; property var defaultAudioSource: null; property var preferredDefaultAudioSource: null
  property QtObject nodes: QtObject { property var values: [] } }
