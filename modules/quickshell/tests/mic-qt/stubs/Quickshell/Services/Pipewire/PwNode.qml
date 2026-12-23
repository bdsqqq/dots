import QtQuick

// quickshell's side of a node (`audio.muted`, a cache) and pipewire's
// (`truth`). as in services/pipewire/node.cpp: a write equal to the cache is
// dropped, any other shows in the cache at once and is sent (`writes`), and
// taking the node anew reads the truth before it's `ready` again.
QtObject {
    id: node
    property int id: 0
    property string name: ""
    property string nickname: ""
    property string description: ""
    property bool isSink: false
    property bool isStream: false
    property bool ready: false
    property QtObject audio: QtObject {
        property bool muted: false
        onMutedChanged: {
            if (node.hearing) return
            node.writes = node.writes.concat([muted])
            if (!node.rejects) node.truth = muted
        }
    }
    property bool truth: false
    property bool rejects: false
    property var writes: []
    property bool hearing: false
    property int refs: 0
    function hear(m) { hearing = true; audio.muted = m; hearing = false }
    // someone else's change; `heard` false: quickshell gets no word of it.
    function outside(m, heard) { truth = m; if (heard !== false) hear(m) }
    function ref() { if (++refs === 1) Qt.callLater(bound) }
    function unref() { if (--refs === 0) ready = false }
    function bound() { if (refs > 0 && !ready) { hear(truth); ready = true } }
}
