// LayoutFile.qml
// the control center's placement config, live: reads controlcenter/layout.json,
// watches it, and exposes the latest valid layout. see docs/CONTROLS.md,
// "place it". checks live in layout.ts (bundled in GridLogic.js); this only
// reads, debounces and swaps.
//
// a bad edit keeps the last good layout (or, before any good read, one Wi-Fi
// disc) and reports every problem in `error`, also logged with the path.
// never writes the file.
//
// @prop path - defaults to the shell's own controlcenter/layout.json
// @prop holding - true while a gesture is active; a reload waits until false,
//   and until the event that ended it is over
// @readonly layout - { slots: [...] }, always valid
// @readonly error - "" or one problem per line (`slots[2].id: unknown "wfi" ...`)
// @readonly source - "file" | "last-good" | "fallback"
// @readonly revision - bumps on every swap, valid or not

import Quickshell
import Quickshell.Io
import QtQuick

import "GridLogic.js" as Grid

Item {
    id: root

    property string path: Quickshell.shellPath("controlcenter/layout.json")
    property bool holding: false
    property int debounceMs: 150

    readonly property var layout: _current.layout
    readonly property string error: _current.error
    readonly property string source: _current.source
    property int revision: 0

    property var _current: ({ layout: Grid.fallbackLayout, error: "", source: "fallback" })
    property var _lastGood: null
    property var _pending: null

    function _apply(read) {
        if (read.source === "file") root._lastGood = read.layout
        root._current = read
        root.revision++
        if (read.error !== "")
            console.warn("layout: " + root.path + " rejected, keeping " + read.source + ":\n" + read.error)
        else
            console.info("layout: " + root.path + " loaded, " + read.layout.slots.length + " slots")
    }

    function _offer(read) {
        // remember a good read now, even if it's held: a broken save during the
        // same gesture then falls back to it, not to the read before.
        if (read.source === "file") root._lastGood = read.layout
        if (root.holding) root._pending = read.source === "file" ? read
            : { layout: root._lastGood || read.layout, error: read.error, source: root._lastGood ? "last-good" : read.source }
        else {
            root._pending = null
            root._apply(read)
        }
    }

    // later, not now: `holding` drops while a release is still being
    // delivered, and the pressed control must get it on the slot it's on.
    onHoldingChanged: if (!holding) Qt.callLater(_flush)
    function _flush() {
        if (holding || _pending === null) return
        const read = _pending
        _pending = null
        _apply(read)
    }

    FileView {
        id: file
        path: root.path
        blockLoading: false
        watchChanges: true
        printErrors: false

        onFileChanged: debounce.restart()
        onLoaded: root._offer(Grid.readLayout(file.text(), root._lastGood))
        onLoadFailed: error => root._offer({
            layout: root._lastGood || Grid.fallbackLayout,
            error: "layout: can't read the file (" + FileViewError.toString(error) + ")",
            source: root._lastGood ? "last-good" : "fallback"
        })
    }

    // editors save in bursts (truncate, write, rename); read once it settles.
    Timer {
        id: debounce
        interval: root.debounceMs
        onTriggered: file.reload()
    }
}
