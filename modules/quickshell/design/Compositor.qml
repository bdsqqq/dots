pragma Singleton

// Compositor.qml
// what the running compositor can do for the glass, probed once at startup.
//
// live glass (primitives/GlassBackdrop.qml) needs niri to hide the glass
// layers from screen capture (../../niri/home.nix, `block-out-from
// "screen-capture" kind="hide"`); without it the glass captures itself and
// repaints forever. the QML reloads straight from the checkout while the rule
// and the niri that parses it only arrive with an activation and a re-login,
// so a token alone can turn live capture on under a compositor that can't
// honour it. the probe asks the running compositor instead:
//
// 1. its pid from $NIRI_SOCKET (niri names it niri.<display>.<pid>.sock),
// 2. its config: `-c`/`--config` on its command line, else its NIRI_CONFIG,
//    else $XDG_CONFIG_HOME/niri/config.kdl,
// 3. live only if that file carries the rule and the running binary
//    (/proc/<pid>/exe, not whatever `niri` is on PATH) validates it: niri
//    26.04 rejects `kind`, and an invalid config never becomes the live one.
//
// anything else (no niri, probe error, a rule only in an `include`d file)
// is frozen: one frame per showing. glass waits for `probed` before it
// captures, so `live` is settled before a capture source is ever set; a
// probe that hasn't answered in `probeTimeoutMs` settles as frozen.
//
// @readonly probed - the answer is in (or timed out)
// @readonly liveCapture - Tokens.liveBackdrop and the compositor hides glass
//   from capture. read once a window maps; never changes after `probed`
// @readonly reason - why, for the log

import QtQuick
import Quickshell
import Quickshell.Io

Item {
    id: root
    visible: false

    property int probeTimeoutMs: 2000

    property bool probed: false
    property bool supported: false
    property string reason: "probing"
    readonly property bool liveCapture: probed && supported && Tokens.liveBackdrop

    function settle(ok: bool, why: string): void {
        if (probed) return
        supported = ok
        reason = why
        probed = true
        console.info("glass: " + (liveCapture ? "live" : "frozen") + " backdrop (" + why + ")")
    }

    Process {
        id: probe
        running: true
        // prints "live" or "frozen <why>"; pure bash apart from niri itself.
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
            [[ $(< "$cfg") == *'block-out-from "screen-capture" kind="hide"'* ]] || { echo "frozen no hide rule in $cfg"; exit; }
            /proc/$pid/exe validate -c "$cfg" >/dev/null 2>&1 || { echo "frozen niri $pid rejects $cfg"; exit; }
            echo "live niri $pid hides glass ($cfg)"
        `]
        stdout: StdioCollector {
            onStreamFinished: {
                const out = text.trim()
                root.settle(out.startsWith("live"), out.replace(/^(live|frozen) ?/, "") || "probe printed nothing")
            }
        }
        onExited: (code, status) => {
            if (code !== 0) root.settle(false, "probe exited " + code)
        }
    }

    Timer {
        running: !root.probed
        interval: root.probeTimeoutMs
        onTriggered: root.settle(false, "probe timed out")
    }
}
