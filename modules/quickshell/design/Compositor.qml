pragma Singleton

// Compositor.qml
// what the running compositor can do for the glass, probed at startup and
// again whenever niri reloads its config.
//
// live glass (primitives/GlassBackdrop.qml) needs niri to hide the glass
// layers from screen capture (../../niri/home.nix, `block-out-from
// "screen-capture" kind="hide"`, or "self-capture" where niri has it:
// ../../niri/default.nix); without it the glass captures itself and
// repaints forever. the QML reloads straight from the checkout while the rule
// and the niri that parses it only arrive with an activation and a re-login,
// so a token alone can turn live capture on under a compositor that can't
// honour it. niri's IPC doesn't report block-out, so the probe reads what the
// running compositor loaded:
//
// 1. its pid from $NIRI_SOCKET (niri names it niri.<display>.<pid>.sock),
// 2. its config: `-c`/`--config` on its command line, else its NIRI_CONFIG,
//    else $XDG_CONFIG_HOME/niri/config.kdl. a line `include "/absolute"` in it
//    is read in its place; any other include fails 4,
// 3. the running binary (/proc/<pid>/exe, not whatever `niri` is on PATH)
//    validates it: niri 26.04 rejects `kind`, and an invalid config never
//    becomes the live one,
// 4. the parsed config (primitives/niri.ts hidesFromCapture) has an active
//    layer-rule hiding every glass namespace: comments, slashdashes, other
//    namespaces and later overriding rules don't count, an `include` fails.
//
// niri recomputes layer rules on every reload, so the probe reruns on each
// ConfigLoaded from niri's event stream (also replayed once on connect):
// removing the rule turns `liveCapture` off while glass is mapped, which stops
// its capture requests. what ConfigLoaded can't tell apart (niri.ts
// glassVerdict):
//
// - `niri msg action load-config-file --path <other>` loads and from then on
//   watches another file without changing argv. the probe stamps the file it
//   reads; a reload that leaves the stamp unchanged loaded something else, so
//   the glass freezes until a reload comes with a changed stamp (niri watching
//   the main config again and it changing) or the shell restarts.
// - niri drops slow event-stream readers: while the stream is down nothing
//   tells us about reloads, so the glass freezes, reconnects with backoff
//   (0.5s doubling to 30s, no timer while connected) and reprobes on the
//   replay before going live.
//
// anything else (no niri, probe error, a timeout) is frozen too: one frame per
// showing.
//
// @readonly probed - a first answer is in (or timed out)
// @readonly liveCapture - Tokens.liveBackdrop and the compositor hides glass
//   from capture. can change while glass is mapped
// @readonly panelsRecorded - "shown" or "hidden": whether other programs'
//   recordings and screenshots have the glass surfaces in them. "" if not known
// @readonly reason - why, for the log

import QtQuick
import Quickshell
import Quickshell.Io
import "../primitives/FrameLogic.js" as Logic

Item {
    id: root
    visible: false

    property int probeTimeoutMs: 2000

    property bool probed: false
    property bool supported: false
    property string reason: "probing"
    property string panels: ""
    readonly property string panelsRecorded: probed && supported ? panels : ""
    readonly property bool liveCapture: probed && supported && Tokens.liveBackdrop
    // The handheld's extra layer isn't part of the six desktop panels.
    property bool hidesFeedback: false
    readonly property bool feedbackLive: liveCapture && hidesFeedback

    // niri.ts GlassState, minus streamUp (events.connected).
    property var stamp: null
    property bool foreign: false

    function settle(stampNow: var, ok: bool, why: string, shown: string): void {
        probeTimer.stop()
        panels = shown
        const v = Logic.glassVerdict({ streamUp: events.connected, stamp: root.stamp, foreign: root.foreign },
                                     { trigger: inflight ?? "start", stamp: stampNow, ok: ok, why: why })
        inflight = null
        stamp = v.stamp
        foreign = v.foreign
        const changed = !probed || v.live !== supported
        supported = v.live
        reason = v.why
        probed = true
        if (changed) console.info("glass: " + (liveCapture ? "live" : "frozen") + " backdrop (" + v.why + ")")
        if (pending !== null) {
            const t = pending
            pending = null
            reprobe(t)
        }
    }

    // the trigger of the probe in flight; a ConfigLoaded during it reprobes
    // once that one settles, keeping the strongest trigger.
    property var inflight: null
    property var pending: null
    function reprobe(trigger: string): void {
        if (probe.running) {
            pending = Logic.strongerTrigger(pending, trigger)
            return
        }
        inflight = trigger
        probe.running = true
        probeTimer.restart()
    }

    Component.onCompleted: reprobe("start")

    Process {
        id: probe
        // prints "ok <stamp>|<what>" then the config, or "frozen <why>"; pure
        // bash apart from niri and stat.
        command: ["bash", "-c", `
            sock=$NIRI_SOCKET
            [[ -n $sock ]] || { echo "frozen no NIRI_SOCKET"; exit; }
            pid=\${sock%.sock}; pid=\${pid##*.}
            [[ $pid =~ ^[0-9]+$ && -e /proc/$pid/exe ]] || { echo "frozen no niri pid in $sock"; exit; }
            cfg=
            mapfile -d '' args < /proc/$pid/cmdline
            for ((i = 1; i < \${#args[@]}; i++)); do
                case \${args[i]} in
                    -c|--config) cfg=\${args[i+1]} ;;
                    --config=*) cfg=\${args[i]#--config=} ;;
                esac
            done
            if [[ -z $cfg ]]; then
                mapfile -d '' envs < /proc/$pid/environ
                for e in "\${envs[@]}"; do [[ $e == NIRI_CONFIG=* ]] && cfg=\${e#NIRI_CONFIG=}; done
            fi
            [[ -n $cfg ]] || cfg=\${XDG_CONFIG_HOME:-$HOME/.config}/niri/config.kdl
            [[ -r $cfg ]] || { echo "frozen unreadable $cfg"; exit; }
            files=("$cfg")
            whole='^include "(/[^"]+)"$'
            while IFS= read -r line || [[ -n $line ]]; do [[ $line =~ $whole ]] && files+=("\${BASH_REMATCH[1]}"); done < "$cfg"
            stamp=$(stat -L -c '%d:%i %s %.9Y' -- "\${files[@]}") || { echo "frozen can't stat \${files[*]}"; exit; }
            stamp=\${stamp//$'\\n'/, }
            /proc/$pid/exe validate -c "$cfg" >/dev/null 2>&1 || { echo "frozen niri $pid rejects $cfg"; exit; }
            echo "ok $stamp|niri $pid ($cfg)"
            while IFS= read -r line || [[ -n $line ]]; do
                if [[ $line =~ $whole ]]; then cat -- "\${BASH_REMATCH[1]}"; echo; else printf '%s\\n' "$line"; fi
            done < "$cfg"
        `]
        stdout: StdioCollector {
            onStreamFinished: {
                const nl = text.indexOf("\n")
                const head = (nl < 0 ? text : text.slice(0, nl)).trim()
                const bar = head.indexOf("|")
                if (!head.startsWith("ok ") || bar < 0) {
                    root.settle(null, false, head.replace(/^frozen ?/, "") || "probe printed nothing", "")
                    return
                }
                const config = text.slice(nl + 1)
                const check = Logic.hidesFromCapture(config, Logic.glassNamespaces)
                root.hidesFeedback = check.ok && Logic.hidesFromCapture(config, ["quickshell-edge-feedback"]).ok
                root.settle(head.slice(3, bar), check.ok, head.slice(bar + 1) + ": " + check.why, check.panels)
            }
        }
        onExited: (code, status) => {
            if (code !== 0) root.settle(null, false, "probe exited " + code, "")
        }
    }

    Timer {
        id: probeTimer
        interval: root.probeTimeoutMs
        onTriggered: root.settle(null, false, "probe timed out", "")
    }

    // niri replays ConfigLoaded on connect and sends it on every reload.
    // others reuse this stream (verticals/DisplaysProvider.qml rereads outputs).
    signal configLoaded()
    property bool replayed: false
    property int retryMs: 0
    Socket {
        id: events
        path: Quickshell.env("NIRI_SOCKET") ?? ""
        connected: path.length > 0
        onConnectedChanged: {
            if (!connected) {
                // quickshell's Socket doesn't reconnect on its own.
                root.supported = false
                root.reason = "niri event stream down"
                console.info("glass: frozen backdrop (niri event stream down)")
                root.retry()
                return
            }
            reconnect.stop()
            root.retryMs = 0
            root.replayed = false
            write(JSON.stringify("EventStream") + "\n")
            flush()
        }
        // a failed connect attempt emits no connectedChanged.
        onError: if (!connected) root.retry()
        parser: SplitParser {
            onRead: line => {
                if (line.indexOf("\"ConfigLoaded\"") < 0) return
                const trigger = root.replayed ? "reload" : "replay"
                root.replayed = true
                root.configLoaded()
                console.info("glass: niri config " + (trigger === "reload" ? "reloaded" : "replayed") + ", reprobing")
                root.reprobe(trigger)
            }
        }
    }

    function retry(): void {
        if (events.path.length === 0 || reconnect.running) return
        retryMs = Logic.reconnectDelay(retryMs)
        reconnect.interval = retryMs
        reconnect.start()
    }

    Timer {
        id: reconnect
        onTriggered: events.connected = true
    }
}
