import QtQuick

// end(text, code): the command finished. signal(n) kills it: what it had
// printed by then (`buffered`) still arrives, as from the real one.
QtObject {
    id: p
    property var command: []
    property bool running: false
    property var processId: running ? 4242 : null
    property var stdout: null
    property string buffered: ""
    property int run: 0
    signal exited(int code, int status)
    onRunningChanged: {
        if (!running) return
        run++
        buffered = ""
        Procs.live = Procs.live.concat([p])
        Procs.log = Procs.log.concat([command.join(" ")])
    }
    function end(text, code) {
        Procs.live = Procs.live.filter(x => x !== p)
        if (stdout) { stdout.text = text; stdout.streamFinished() }
        exited(code || 0, code === 9 ? 1 : 0)
        running = false
    }
    function signal(n) {
        const r = run
        Qt.callLater(() => { if (running && run === r) end(buffered, n) })
    }
}
