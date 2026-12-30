// Runner.qml
// runs what the launcher's commands do, and says so when one didn't work: the
// launcher has closed by then. one for the shell, not one per screen: turning
// a display off takes its launcher along, and with it what became of that.
//
// a command is steps (results.ts), run in order up to the first that fails. commands
// wait for each other, so "volume 10, volume 50" ends at 50; a program has
// `stepLimit` to end, or it is killed and the next command goes. what ends the
// session or sleeps (`leaves`) waits for nobody.
//
// a call, { vertical, op, input }, is asked of the registry, whose answer is only
// "accepted". what became of it is in its book, by the op's own timeout at the
// latest; other commands don't wait for that.
//
// every command ends in finish(): one `launcher.command` event, and for a failure
// a notification. nothing runs at rest.
//
// ../shell.qml loads it by path, not as a type: see ShellEvents.qml there.
//
// @prop registry - verticals/Registry.qml; null: every call fails, and says so
// @fn run(commandId, title, steps)
// @fn say(title, why) - the notification alone, for what never was a command

import QtQuick
import Quickshell
import Quickshell.Io
import "../primitives/FrameLogic.js" as Events

Scope {
    id: root

    property var registry: null
    // the slowest here is `systemctl start legion-power-profile@…`, which waits
    // for the unit: battery.ts gives the same one 15 s. the rest take well
    // under a second, or hang (bluetoothctl without bluetoothd).
    property int stepLimit: 15000

    // { id, title, steps, at, event, over }; the first one is running.
    property var queue: []
    // [{ request, call, job }]: accepted by the registry, not settled yet.
    property var asked: []

    function run(commandId: string, title: string, steps: var): void {
        const job = { id: commandId, title: title, steps: steps, at: 0, event: null, over: false }
        tell(() => job.event = Events.beginEvent("launcher.command", "interactive", { action: commandId, stepCount: steps.length }))
        if (leaves(steps[0])) {
            step(job)
            return
        }
        queue.push(job)
        if (queue.length === 1) step(job)
    }
    function leaves(argv: var): bool {
        return argv?.[0] === "systemctl" && ["suspend", "reboot", "poweroff"].indexOf(argv[1]) >= 0
            || argv?.[0] === "niri" && argv.slice(1, 4).join(" ") === "msg action quit"
    }
    function step(job: var): void {
        const what = job.steps[job.at]
        if (!what) fail(job, "no_steps", "nothing to run", {})
        else if (what.vertical !== undefined) ask(job, what)
        else {
            const p = process.createObject(root, { command: what })
            // set here: createObject would hand it a copy, which is never queue[0].
            p.job = job
            p.running = true
        }
    }
    function passed(job: var, outcome: string, values: var): void {
        if (job.at + 1 < job.steps.length) {
            job.at++
            step(job)
        } else finish(job, outcome, "", values)
    }
    // the next command starts before this one is told of.
    function release(job: var): void {
        if (queue[0] !== job) return
        queue.shift()
        if (queue.length > 0) step(queue[0])
    }
    // `why`: for the user, "" if there is nothing to say.
    function finish(job: var, outcome: string, why: string, values: var): void {
        if (job.over) return
        job.over = true
        release(job)
        if (outcome === "failed" && why !== "") say(job.title, why)
        tell(() => job.event?.finish(outcome, values))
    }
    function fail(job: var, reason: string, why: string, values: var): void {
        finish(job, "failed", why, Object.assign({ reasonCode: reason, failedStep: job.at + 1 }, values))
    }
    function say(title: string, why: string): void {
        Quickshell.execDetached(["notify-send", "--app-name=Launcher", "--", title, why])
    }
    // a command goes on whatever becomes of its event.
    function tell(what: var): void {
        try { what() } catch (e) { console.warn("launcher: no event: " + e) }
    }

    // ---- calls
    function failCall(job: var, call: var, reason: string): void {
        fail(job, reason, registry ? registry.failText(call.vertical, call.op, reason) : "unavailable", {})
    }
    function ask(job: var, call: var): void {
        let start = { error: "unavailable" }
        try { if (registry) start = registry.invoke(call.vertical, call.op, call.input) } catch (e) {
            console.warn("launcher: " + call.vertical + " " + call.op + ": " + e)
            start = { error: "driver" }
        }
        if (start.error) {
            failCall(job, call, start.error)
            return
        }
        asked = asked.concat([{ request: start.accepted, call: call, job: job }])
        if (job.at + 1 === job.steps.length) release(job)
        follow()
    }
    function follow(): void {
        const settled = []
        asked = asked.filter(a => {
            const r = registry?.book?.requests.find(q => q.id === a.request)
            if (r?.phase === "pending") return true
            settled.push([a, r])
            return false
        })
        for (const [a, r] of settled) {
            if (r?.phase === "applied") passed(a.job, "succeeded", {})
            // something asked for since took its place: not a failure.
            else if (r?.reason === "replaced") finish(a.job, "skipped", "", { reasonCode: "replaced" })
            else failCall(a.job, a.call, r?.reason ?? "driver")
        }
    }
    onRegistryChanged: follow()
    Connections {
        target: root.asked.length > 0 ? root.registry : null
        ignoreUnknownSignals: true
        // later: the registry is still in the middle of it.
        function onBookChanged(): void { Qt.callLater(root.follow) }
    }

    // ---- programs
    // the line that says why: the first of what it complained of, or the last
    // of what it printed. eventText takes out what looks like a credential.
    function reasonIn(err: string, out: string): string {
        const lines = text => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).filter(l => l.trim() !== "")
        return Events.eventText(lines(err)[0] ?? lines(out).pop() ?? "", 160)
    }
    readonly property Component process: Component {
        Process {
            id: running_

            property var job
            property bool ended: false

            stdout: StdioCollector { id: replied }
            stderr: StdioCollector { id: complained }
            readonly property Timer limit: Timer {
                interval: root.stepLimit
                running: running_.running
                // doesn't wait for its exit: what hangs in the kernel has none.
                onTriggered: {
                    running_.ended = true
                    running_.signal(9)
                    root.fail(running_.job, "timeout", "no answer after " + Math.round(root.stepLimit / 1000) + " s", {})
                }
            }
            // one that can't start never exits.
            onRunningChanged: if (!running) Qt.callLater(neverRan)
            function neverRan(): void {
                if (ended) return
                ended = true
                root.fail(job, "start_failed", "couldn't start " + command[0], {})
                destroy()
            }
            // destroyed only here or above: qt waits for a process it destroys.
            onExited: function(code, status) {
                const late = ended, signalled = code === 0 && status !== 0
                ended = true
                if (late) {}
                else if (code !== 0 || signalled)
                    root.fail(job, signalled ? "signalled" : "command_failed", root.reasonIn(complained.text, replied.text) || (signalled ? "it was killed" : "it failed with code " + code),
                        { exitCode: code, error: complained.text || replied.text })
                // most only say they exited.
                else root.passed(job, "unknown", { reasonCode: "dispatched", exitCode: 0 })
                destroy()
            }
        }
    }
}
