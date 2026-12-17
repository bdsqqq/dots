pragma Singleton

// Compositor.qml
// what the running compositor can do for the glass, probed at startup and
// again whenever niri reloads its config.
//
// live glass (primitives/GlassBackdrop.qml) needs niri to hide the glass
// layers from screen capture (../../niri/home.nix, `block-out-from
// "screen-capture" kind="hide"`); without it the glass captures itself and
// repaints forever. the QML reloads straight from the checkout while the rule
// and the niri that parses it only arrive with an activation and a re-login,
// so a token alone can turn live capture on under a compositor that can't
// honour it. niri's IPC doesn't report block-out, so the probe reads what the
// running compositor loaded:
//
// 1. its pid from $NIRI_SOCKET (niri names it niri.<display>.<pid>.sock),
// 2. its config: `-c`/`--config` on its command line, else its NIRI_CONFIG,
//    else $XDG_CONFIG_HOME/niri/config.kdl,
// 3. the running binary (/proc/<pid>/exe, not whatever `niri` is on PATH)
//    validates it: niri 26.04 rejects `kind`, and an invalid config never
//    becomes the live one,
// 4. the parsed config (primitives/niri.ts hidesFromCapture) has an active
//    layer-rule hiding every glass namespace: comments, slashdashes, other
//    namespaces and later overriding rules don't count, an `include` fails.
//
// niri recomputes layer rules on every reload, so the probe reruns on each
// ConfigLoaded from niri's event stream (also sent once on connect): removing
// the rule turns `liveCapture` off while glass is mapped, which stops its
// capture requests. anything else (no niri, probe error, a timeout) is frozen:
// one frame per showing.
//
// @readonly probed - a first answer is in (or timed out)
// @readonly liveCapture - Tokens.liveBackdrop and the compositor hides glass
//   from capture. can change while glass is mapped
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
    readonly property bool liveCapture: probed && supported && Tokens.liveBackdrop

    function settle(ok: bool, why: string): void {
        probeTimer.stop()
        const changed = !probed || ok !== supported
        supported = ok
        reason = why
        probed = true
        if (changed) console.info("glass: " + (liveCapture ? "live" : "frozen") + " backdrop (" + why + ")")
        if (rerun) {
            rerun = false
            reprobe()
        }
    }

    // a reload while a probe runs reprobes once that one settles.
    property bool rerun: false
    function reprobe(): void {
        if (probe.running) {
            rerun = true
            return
        }
        probe.running = true
        probeTimer.restart()
    }

    Component.onCompleted: reprobe()

    Process {
        id: probe
        // prints "ok <what>" then the config, or "frozen <why>"; pure bash
        // apart from niri itself.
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
            /proc/$pid/exe validate -c "$cfg" >/dev/null 2>&1 || { echo "frozen niri $pid rejects $cfg"; exit; }
            echo "ok niri $pid ($cfg)"
            cat -- "$cfg"
        `]
        stdout: StdioCollector {
            onStreamFinished: {
                const nl = text.indexOf("\n")
                const head = (nl < 0 ? text : text.slice(0, nl)).trim()
                if (!head.startsWith("ok ")) {
                    root.settle(false, head.replace(/^frozen ?/, "") || "probe printed nothing")
                    return
                }
                const check = Logic.hidesFromCapture(text.slice(nl + 1), Logic.glassNamespaces)
                root.settle(check.ok, head.slice(3) + ": " + check.why)
            }
        }
        onExited: (code, status) => {
            if (code !== 0) root.settle(false, "probe exited " + code)
        }
    }

    Timer {
        id: probeTimer
        interval: root.probeTimeoutMs
        onTriggered: root.settle(false, "probe timed out")
    }

    // niri replays ConfigLoaded on connect and sends it on every reload.
    Socket {
        id: events
        path: Quickshell.env("NIRI_SOCKET") ?? ""
        connected: path.length > 0
        onConnectedChanged: {
            if (!connected) return
            write(JSON.stringify("EventStream") + "\n")
            flush()
        }
        parser: SplitParser {
            onRead: line => {
                if (line.indexOf("\"ConfigLoaded\"") < 0) return
                console.info("glass: niri config loaded, reprobing")
                root.reprobe()
            }
        }
    }
}
