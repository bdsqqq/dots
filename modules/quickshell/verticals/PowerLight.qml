// PowerLight.qml
// the power button's light: runs `go-power-led` for powerlight.ts, one
// command at a time. driven by niri's monitor power (NiriState.monitorsOn),
// the saved policy and the battery detail opening; at rest nothing runs.
//
// @prop registry - Registry.qml: niriState and what is saved; null: does nothing

import QtQuick
import Quickshell
import Quickshell.Io

import "Logic.js" as Logic

Scope {
    id: light

    property var registry: null
    signal failed(string request, string reason)
    // what the driver said about the failure it tells of next (Registry.qml report).
    property string failedWhy: ""

    property var ctl: Logic.lightInit
    readonly property var readback: registry ? Logic.lightReadback(ctl) : null

    readonly property var screenOn: registry && registry.niriState ? registry.niriState.monitorsOn : null
    readonly property bool savedReady: registry !== null && registry.savedReady
    onScreenOnChanged: feed({ kind: "screen", on: screenOn })
    onSavedReadyChanged: load()
    Component.onCompleted: {
        feed({ kind: "screen", on: screenOn })
        load()
    }
    function load(): void {
        if (savedReady) feed({ kind: "loaded", policy: registry.saved("battery").powerLight })
    }

    function set(request: string, policy: string): void {
        registry.save("battery", { powerLight: policy })
        feed({ kind: "set", policy: policy, request: request })
    }
    // the detail opened: read what the light really is.
    function look(): void {
        if (registry) feed({ kind: "look" })
    }

    function feed(e: var): void {
        const next = Logic.lightStep(ctl, e)
        ctl = next.ctl
        if (next.fail !== "") failedWhy = "go-power-led exited " + (e.code ?? -1) + ": " + (e.out ?? "")
        if (next.fail !== "") failed(next.fail, "driver")
        if (next.run === "") return
        // 127: no such command. a hung one ends, or nothing after it would run.
        runner.command = ["sh", "-c", "command -v go-power-led >/dev/null || exit 127; exec timeout -k 1 5 go-power-led \"$1\"", "sh", next.run]
        runner.running = true
    }

    Process {
        id: runner
        stdout: StdioCollector { id: said }
        // later: a process can't start again from inside its own exit.
        onExited: code => Qt.callLater(light.feed, { kind: "exit", code: code, out: said.text })
    }
}
