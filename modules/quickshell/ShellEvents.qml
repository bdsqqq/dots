// ShellEvents.qml
// sends the shell's events (primitives/events.ts) to journald, which otelcol
// already forwards (../o11y), and times the surfaces' way in and out.
//
// why not console.info: quickshell puts a level and a category before the text,
// and colours both, which makes journald export the line as bytes. so the lines
// go through one `systemd-cat tee`, started for the first batch, under the name
// `quickshell`. why not journald's socket: with a reader that has stopped,
// quickshell's Socket keeps a core busy, and without one it logs every attempt.
//
// tee says back each line that journald's socket took. until all are, the next batch waits in
// the queue, which is bounded (events.ts), so a journald that is stuck or gone
// costs that and one start per `retryIn`, and only while events come.
//
// at rest there is no timer or frame callback, and tee sleeps in a read.
//
// what every event says of the shell is read once per load, by one niced
// script: a hash of its code, and HEAD only if its code is exactly this. not of
// the settings the shell writes itself (controlcenter/*.json), which change
// without a load: those have a `configHash` of their own, as of the load.
// until that is in, events wait.
//
// ../shell.qml loads it by path. keep that the last child of the ShellRoot: a reload pairs children by place, so
// one put before others would cost those what they carry over.
//
// @prop slideOf - (surface) => its primitives/Slide.qml on the popup screen, or null
// @prop itemsOf - (surface) => how many things it lists
// @prop frameBudget - () => ms per refresh of that screen, 0 if not known
// @fn asked(was, wanted, trigger, ago) - who has the screen was changed, asked for `ago` ms ago
// @prop forced - () => what unmaps now does so by the watchdog

import QtQuick
import Quickshell
import Quickshell.Io
import "primitives/FrameLogic.js" as Logic

Scope {
    id: root

    property var slideOf: () => null
    property var itemsOf: () => undefined
    property var frameBudget: () => 0
    property var forced: () => false

    // ---- out
    property var identity: null
    property bool reloaded: false
    property double loadedAt: 0

    ElapsedTimer { id: clock }
    Timer {
        id: soon
        interval: 500
        onTriggered: {
            interval = 500
            root.send()
        }
    }
    // lines on their way. one sent again keeps its eventId.
    property var sent: []
    // this tee has got a line through.
    property bool proven: false
    property real retryAt: 0
    property real retryIn: 10000
    readonly property string cat: 'PATH="$PATH:/run/current-system/sw/bin"; exec 3>&1; exec systemd-cat -t quickshell '
    Process {
        id: journal
        command: ["bash", "-c", root.cat + "tee /proc/self/fd/3"]
        stdinEnabled: true
        stdout: SplitParser { onRead: root.arrived() }
        onStarted: root.write()
        onRunningChanged: if (!running) root.gone()
    }
    function send(): void {
        if (identity === null) return
        if (sent.length === 0) sent = Logic.takeEventLines(identity)
        else if (journal.running) return
        if (sent.length === 0) return
        if (journal.running) write()
        else if (clock.elapsed() * 1000 >= retryAt) journal.running = true
        else {
            // once, for what came meanwhile.
            soon.interval = Math.max(1, retryAt - clock.elapsed() * 1000)
            soon.start()
        }
    }
    function write(): void {
        if (sent.length > 0) journal.write(sent.join("\n") + "\n")
    }
    function arrived(): void {
        sent = sent.slice(1)
        proven = true
        retryAt = 0
        retryIn = 10000
        if (sent.length === 0 && Logic.eventsWaiting() > 0) soon.start()
    }
    function gone(): void {
        // journald restarted: the next one gets what this one couldn't.
        if (proven) Qt.callLater(root.send)
        else {
            retryAt = clock.elapsed() * 1000 + retryIn
            retryIn = Math.min(retryIn * 2, 600000)
        }
        proven = false
    }

    // ---- who we are
    Process {
        id: about
        command: ["timeout", "20", "nice", "-n", "19", "bash", "-c", `
            cd "$1" || exit
            shopt -s globstar nullglob
            set -o pipefail
            export LC_ALL=C GIT_OPTIONAL_LOCKS=0 PATH="$PATH:/run/current-system/sw/bin:/etc/profiles/per-user/$(id -un)/bin"
            echo "host $HOSTNAME"
            echo "quickshell $(readlink "/proc/$2/exe")"
            pid=\${3%.sock}; pid=\${pid##*.}
            [[ $pid =~ ^[0-9]+$ ]] && echo "niri $(readlink "/proc/$pid/exe")"
            line=$(journalctl -q -b -o short-unix -n 1 -g 'Reloading configuration' "_PID=$2" 2>/dev/null)
            echo "reload \${line%% *}"
            settings=(controlcenter/{ambient,displays,layout}.json)
            config=$(for f in "\${settings[@]}"; do [[ ! -f $f ]] || sha256sum -- "$f" || exit; done | sha256sum) && echo "config \${config%% *}"

            # from here any failure ends it, before a hash is printed.
            ours() { case $1 in tests/*|docs/*|*node_modules/*) return 1 ;; *.qml|*.js|*.qsb|*.sh|qmldir|*/qmldir) return 0 ;; *) return 1 ;; esac; }
            files=() dirs=(.)
            for f in **/*; do
                if [[ -d $f && ! -L $f ]]; then case $f in tests|tests/*|docs|docs/*|*node_modules*) ;; *) dirs+=("$f") ;; esac
                elif ours "$f"; then files+=("$f"); fi
            done
            ((\${#files[@]})) || exit
            hash=$(sha256sum -- "\${files[@]}" | sha256sum) || exit
            revision=
            if head=$(git rev-parse --verify HEAD 2>/dev/null); then
                here=$(git hash-object --no-filters -- "\${files[@]}") || exit
                here=$(paste -d ' ' <(echo "$here") <(printf '%s\\n' "\${files[@]}") | sort) || exit
                there=$(git ls-tree -r "$head" . | while read -r _ _ blob f; do if ours "$f"; then echo "$blob $f"; fi; done | sort) && [[ $here == "$there" ]] && revision=$head
            fi
            # last, so what changed meanwhile shows. a folder's time is of the last
            # file that came, went or was renamed in it.
            changed=$(stat -L -c %.6Z -- "\${files[@]}" "\${dirs[@]}" | sort -n | tail -n 1) || exit
            echo "changed $changed"
            echo "hash \${hash%% *}"
            [[ -z $revision ]] || echo "revision $revision"
        `, "identity", Quickshell.shellDir, String(Quickshell.processId), Quickshell.env("NIRI_SOCKET") ?? ""]
        stdout: StdioCollector { id: answer }
        // also of a script that failed: the hash comes last, so it isn't in it.
        onExited: root.known(answer.text)
        // one that can't start never exits.
        onRunningChanged: if (!running) Qt.callLater(root.known, "")
    }
    function known(text: string): void {
        if (identity !== null) return
        const launched = Quickshell.launchTime.getTime()
        const next = Logic.readIdentity(text, reloaded ? null : launched)
        identity = next
        Logic.recordEvent("shell.load", "background", "succeeded", loadedAt - (next.startedAt ?? loadedAt), {
            trigger: reloaded ? "reload" : "start",
            reasonCode: next.context.sourceAvailable ? "" : next.context.unverifiedHash ? "changed_while_loading" : "identity_failed"
        })
    }
    Component.onCompleted: {
        loadedAt = Date.now()
        Logic.listenEvents(() => clock.elapsed() * 1000, () => { if (!soon.running) soon.start() })
        if (Logic.eventsWaiting() > 0) soon.start()
        about.running = true
    }
    // a reload deletes this shell, and its tee with what it hasn't read: all that
    // is left goes as the arguments of one that outlives it.
    Component.onDestruction: {
        Logic.leaveEvents()
        const lines = sent.concat(Logic.takeEventLines(identity ?? Logic.noIdentity))
        if (lines.length > 0) Quickshell.execDetached(["timeout", "10", "bash", "-c", cat + "printf '%s\\n' \"$@\"", "events"].concat(lines))
    }

    Connections {
        target: Quickshell
        // the new shell hears this one, before its script can have answered.
        function onReloadCompleted(): void { root.reloaded = true }
        // and the one that stays this one, twice for the same failure.
        function onReloadFailed(why: string): void { Qt.callLater(root.stayed, why) }
    }
    function stayed(why: string): void {
        Logic.recordEvent("shell.load", "background", "failed", 0, { trigger: "reload", reasonCode: "load_failed", error: why })
    }

    // ---- the surfaces
    function asked(was: string, wanted: string, trigger: string, ago: real): void {
        if (was === wanted) return
        // the shell waits for this: nothing that goes wrong here is its problem.
        try { watchAsked(was, wanted, trigger, ago) }
        catch (e) { console.warn("events: " + was + " to " + wanted + ": " + e) }
    }
    function watchAsked(was: string, wanted: string, trigger: string, ago: real): void {
        for (let i = 0; i < watches.count; i++) {
            const w = watches.objectAt(i)
            if (w?.modelData === was) w.leave(wanted === "none" ? trigger : "replaced", ago)
            else if (w?.modelData === wanted) w.enter(trigger, ago)
        }
    }
    Instantiator {
        id: watches
        model: ["launcher", "controls", "center"]
        delegate: QtObject {
            id: watch
            required property string modelData
            readonly property var slide: root.slideOf(modelData)
            // primitives/events.ts EventRun and FrameRun, while one is under way.
            property var opening: null
            property var closing: null
            property var frames: null
            property real shownAt: -1
            // it unmapped at once, before its close was told: how long it was up.
            property var gone: null

            function enter(trigger: string, ago: real): void {
                gone = null
                over("closing", "skipped", { reasonCode: "reopened" })
                opening = Logic.beginEvent("surface.open", "interactive", { surface: modelData, trigger: trigger }, ago)
                frames = Logic.frameRun(root.frameBudget())
            }
            function leave(trigger: string, ago: real): void {
                over("opening", "skipped", { reasonCode: "cancelled" })
                if (!slide?.mapped && gone === null) return
                closing = Logic.beginEvent("surface.close", "interactive", { surface: modelData, trigger: trigger,
                    visibleMs: gone ?? (shownAt < 0 ? null : Logic.eventNow() - shownAt) }, ago)
                frames = Logic.frameRun(root.frameBudget())
                if (gone !== null) over("closing", "succeeded", {})
                gone = null
            }
            function over(which: string, outcome: string, values: var): void {
                const run = watch[which], seen = frames
                if (run === null) return
                watch[which] = null
                frames = null
                run.finish(outcome, Object.assign({ itemCount: root.itemsOf(modelData),
                    firstFrameMs: which === "opening" && seen.first !== null ? seen.first - run.started : null }, Logic.frameValues(seen), values))
            }
            function arrived(): void {
                if (opening !== null && frames.first !== null && slide.isOpen && slide.still) over("opening", "succeeded", {})
            }
            onSlideChanged: {
                over("opening", "skipped", { reasonCode: "screen_changed" })
                over("closing", "skipped", { reasonCode: "screen_changed" })
            }
            readonly property Connections motion: Connections {
                target: watch.slide
                function onStillChanged(): void { watch.arrived() }
                function onUnmapped(): void {
                    if (watch.closing === null && watch.shownAt >= 0) watch.gone = Logic.eventNow() - watch.shownAt
                    watch.shownAt = -1
                    watch.over("closing", root.forced() ? "degraded" : "succeeded", { reasonCode: root.forced() ? "forced" : "" })
                }
            }
            // only while it moves in or out.
            readonly property Connections swaps: Connections {
                target: watch.frames !== null ? watch.slide?.Window.window ?? null : null
                function onFrameSwapped(): void {
                    if (watch.frames === null || !watch.slide.mapped || !watch.slide.revealed) return
                    const now = Logic.eventNow()
                    if (watch.opening !== null && watch.shownAt < 0) watch.shownAt = now
                    Logic.frameSeen(watch.frames, now, !watch.slide.held)
                    watch.arrived()
                }
            }
        }
    }
}
