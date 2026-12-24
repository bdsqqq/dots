// Settled.qml
// whether a change to `item` is one to animate: `on` once a frame has shown it
// as it is. appearing is no change, so whatever lands before that (a closed
// window's news as it opens, a first reading, a glass still being taken) is
// there at once. gate a Behavior's `enabled` with it, and set the property anew
// in its onEnabledChanged: disabled, qt lets a running animation play on until
// the next write (qquickbehavior.cpp), into the next opening.
//
// listens for that one frame only: nothing runs at rest.
//
// @prop item - what is drawn
// @prop known - its state is in, not a stand-in
// @prop on - read-only
// an ancestor with a true `settling` keeps `on` false: nobody sees it yet.

import QtQuick
import QtQuick.Window

QtObject {
    id: root

    required property Item item
    property bool known: true
    readonly property bool on: ready && drawn

    readonly property var window: item.Window.window
    readonly property bool hidden: {
        for (let p = item.parent; p; p = p.parent) if (p.settling === true) return true
        return false
    }
    readonly property bool ready: known && !hidden && item.visible && window !== null && window.visible
    // the frame that takes in what stands now has begun; then it is out.
    property bool begun: false
    property bool drawn: false
    onReadyChanged: {
        begun = false
        drawn = false
        // a reading that changed no pixel still needs its frame.
        if (ready) window.update()
    }

    readonly property Connections frames: Connections {
        target: root.window
        enabled: root.ready && !root.drawn
        function onAfterAnimating() { root.begun = true }
        function onFrameSwapped() { if (root.begun) root.drawn = true }
    }
}
