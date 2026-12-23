// RecordProvider.qml
// the record vertical's provider (record.ts), over `cleanshot-niri
// record-output <name> [--sound]` and `record-stop` (modules/niri). the script
// leaves its state in ~/.local/state/cleanshot-niri: recording.pid, .path and
// .info ("<pid> <sound|silent> <encoder>"); the keybind writes the first two.
//
// nothing polls. FileView's inotify says when recording.pid changes; then one
// `watcher` checks that the pid is a live recorder, prints it, and becomes
// `waitpid`, which sleeps until that process exits. so a recording is on
// exactly while its encoder runs, whoever started it, and the pid file an
// encoder leaves behind when it dies reads as off.
//
// the script never notifies, so this does: the file once the shell's stop
// saved it, and every failure. a recording the keybind stops is the keybind's
// to announce.
//
// @prop registry - Registry.qml: the primary display, and what's saved ({ sound })
// readback: record.ts RecordReadback, null until the script was looked for
// dispatch(request, "setRecording", { on, output, sound }) | ("setSound", on)
// failed(request, "driver")

import QtQuick
import Quickshell
import Quickshell.Io

import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    readonly property string dir: Quickshell.env("HOME") + "/.local/state/cleanshot-niri"
    // null until looked for.
    property var backend: null
    // the running encoder, record.ts recordLine's.
    property var live: null
    property string last: ""
    property bool broke: false

    // where the panel opens (shell.qml popupScreen): the primary display. with
    // several and no primary known, none: never guess whose picture to take.
    readonly property string output: {
        const names = Quickshell.screens.map(s => s.name)
        const primary = registry ? registry.displaysPrimary : ""
        if (names.indexOf(primary) >= 0) return primary
        return names.length === 1 ? names[0] : ""
    }
    readonly property var readback: backend === null || !registry || !registry.savedReady ? null : ({
        backend: backend,
        live: live,
        output: output,
        sound: registry.saved("record").sound !== false,
        last: last,
        broke: broke
    })

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setSound") { registry.save("record", { sound: target === true }); return }
        if (op !== "setRecording") return
        // the last one is still finishing: record.ts can't see that.
        if (starter.request !== "" || stopper.request !== "") { failed(request, "driver"); return }
        if (target.on) {
            starter.request = request
            starter.command = ["cleanshot-niri", "record-output", target.output].concat(target.sound ? ["--sound"] : [])
            starter.running = true
        } else {
            stopper.request = request
            stopper.running = true
        }
    }

    function notify(title: string, body: string): void {
        Quickshell.execDetached(["notify-send", "--app-name=Screen Recording", "--", title, body])
    }
    function fileName(path: string): string {
        return path.slice(path.lastIndexOf("/") + 1)
    }
    function fail(request: string, title: string, why: string): void {
        console.warn("record: " + title + ": " + why.trim())
        failed(request, "driver")
        notify(title, "")
    }

    // ---- is something recording?
    property bool watching: false
    // the pid file changed while a watcher or the script was at it: look again after.
    property bool again: false
    function check(): void {
        if (watching || starter.running || stopper.running) { again = true; return }
        again = false
        watching = true
        watcher.running = true
    }
    function checkAgain(): void { if (again) check() }

    Process {
        running: true
        command: ["sh", "-c", 'mkdir -p "$1"; command -v cleanshot-niri >/dev/null', "sh", provider.dir]
        onExited: code => {
            provider.backend = code === 0
            if (code !== 0) return
            // now that its directory exists, inotify can wait for the file.
            pidFile.path = provider.dir + "/recording.pid"
            provider.check()
        }
    }
    FileView {
        id: pidFile
        preload: false
        printErrors: false
        watchChanges: true
        onFileChanged: provider.check()
    }
    // a pid outlives its process, and a reboot, so its name has to match too:
    // wf-recorder, under nix's wrapper name, or the script about to become it.
    // the keybind writes the path after the pid.
    Process {
        id: watcher
        command: ["sh", "-c", `cd "$1" || exit
pid=$(cat recording.pid 2>/dev/null)
[ -n "$pid" ] || exit
case "$(cat "/proc/$pid/comm" 2>/dev/null)" in
  wf-recorder*|.wf-recorder*|cleanshot-niri*) ;;
  *) exit ;;
esac
[ -s recording.path ] || sleep 0.2
sound=
read -r of sound encoder 2>/dev/null < recording.info
[ "$of" = "$pid" ] || sound=
printf '%s\\t%s\\t%s\\t%s\\n' "$pid" "$(stat -c %Y recording.pid)" "$sound" "$(cat recording.path)"
exec waitpid --exited "$pid"`, "sh", provider.dir]
        stdout: SplitParser {
            onRead: line => {
                const got = Logic.recordLine(line)
                if (got === null) return
                provider.broke = false
                provider.live = got
                starter.request = ""
            }
        }
        onExited: {
            provider.watching = false
            const was = provider.live
            if (starter.request !== "" && !starter.running) {
                const request = starter.request
                starter.request = ""
                provider.fail(request, "Recording failed", "the encoder was gone right after it started")
            } else if (was !== null && !stopper.running) {
                provider.live = null
                provider.last = was.path
                aftermath.pid = was.pid
                aftermath.path = was.path
                aftermath.running = true
            }
            Qt.callLater(provider.checkAgain)
        }
    }
    // the encoder ended and this shell didn't ask. whoever stopped it clears
    // the pid file around then; still there, the encoder died by itself, and
    // record-stop only cleans up.
    Process {
        id: aftermath
        property string pid: ""
        property string path: ""
        command: ["sh", "-c", 'sleep 0.5; [ "$(cat "$1/recording.pid" 2>/dev/null)" = "$2" ] && { cleanshot-niri record-stop >/dev/null 2>&1; exit 9; }; exit 0', "sh", provider.dir, pid]
        onExited: code => {
            if (code !== 9) return
            provider.broke = provider.live === null
            console.warn("record: the encoder ended by itself: " + path)
            provider.notify("Recording stopped early", provider.fileName(path) + " may not play")
        }
    }

    // ---- start and stop
    Process {
        id: starter
        property string request: ""
        stderr: StdioCollector { id: startError }
        // its request stays pending until the watcher has seen the encoder.
        onExited: code => {
            if (code !== 0) {
                const asked = request
                request = ""
                provider.fail(asked, "Recording failed", startError.text)
            }
            provider.again = true
            Qt.callLater(provider.checkAgain)
        }
    }
    Process {
        id: stopper
        property string request: ""
        command: ["cleanshot-niri", "record-stop"]
        stdout: StdioCollector { id: stopped }
        stderr: StdioCollector { id: stopError }
        onExited: code => {
            const asked = request
            const path = stopped.text.trim()
            request = ""
            if (code !== 0) provider.fail(asked, provider.watching ? "Recording didn't stop" : "Recording failed", stopError.text)
            // no path: it had ended before the script looked.
            else if (path !== "") {
                provider.last = path
                provider.notify("Recording saved", provider.fileName(path))
            }
            if (code === 0 || !provider.watching) provider.live = null
            Qt.callLater(provider.checkAgain)
        }
    }
}
