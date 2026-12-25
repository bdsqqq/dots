pragma ComponentBehavior: Bound
import QtQml
import Quickshell
import "Logic.js" as Logic

QtObject {
    id: wait
    signal triggered()

    property Timer normal: Timer { onTriggered: wait.triggered() }
    property ElapsedTimer clock: ElapsedTimer {}
    property Shot pending: null
    property int generation: 0
    property int delay: 0

    function apply(next: var): void {
        if (next.timer < 0) return
        disarm(true)
        if (next.timer === 0) normal.stop()
        else if (next.state.wait === "retry" && Logic.watchCalm(next.state) && next.timer >= Logic.watchCalmRetryMs(0)) {
            normal.stop()
            delay = next.timer
            clock.restartMs()
            arm(delay)
        } else {
            normal.interval = next.timer
            normal.restart()
        }
    }

    // a QML Timer wakes the animation driver and can redraw every idle window.
    // delayed destruction uses the event loop instead. never run provider code
    // inside destruction: the owner itself may be going away.
    component Shot: QtObject {
        id: shot
        property bool armed: true
        Component.onDestruction: {
            if (armed && wait && wait.pending === shot)
                Qt.callLater(wait.expired, wait.generation)
        }
    }
    property Component once: Component { Shot {} }
    function arm(ms: int): void {
        pending = once.createObject(wait)
        pending.destroy(ms)
    }
    function disarm(cancel: bool): void {
        generation++
        if (!pending) return
        pending.armed = false
        if (cancel) pending.destroy()
        pending = null
    }
    Component.onDestruction: disarm(false)

    function expired(ticket: int): void {
        if (ticket !== generation) return
        const remaining = delay - clock.elapsedMs()
        if (remaining > 0) arm(remaining) // coarse timers can run early
        else triggered()
    }
}
