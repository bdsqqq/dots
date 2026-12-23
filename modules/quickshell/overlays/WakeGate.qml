// WakeGate.qml
// "press any button three times": what an accidental wake gets instead of the
// desktop. black on every screen from just before a suspend (logind waits for
// it) until the power button, three presses or anything unexpected ends it.
// verticals/wake.ts decides; this runs its effects and draws one line.
//
// one helper, `quickshell-wake` (verticals/wake-gate.c), holds logind's delay
// lock, blocked, for as long as the shell runs; nothing else does while awake.
// it exits with our pipe, and its exit wakes the device normally.
//
// `qs ipc call wake dark`: every screen off, and a touch asks first
// instead of lighting the desktop. the launcher and the displays card use it.
//
// @prop server - the NotificationServer: a critical notification is never covered

import Quickshell
import Quickshell.Io
import Quickshell.Services.Notifications
import Quickshell.Wayland
import QtQuick

import "../design" as Design
import "../primitives" as Primitives
import "../verticals/Logic.js" as Logic

Scope {
    id: gate

    property var server: null
    property var ctl: Logic.wakeInit()
    readonly property bool covered: Logic.wakeCovered(ctl)
    readonly property bool asking: Logic.wakeAsking(ctl)
    readonly property string prompt: Logic.wakePrompt(ctl)
    readonly property bool critical: {
        const list = server?.trackedNotifications?.values ?? []
        for (let i = 0; i < list.length; i++) if (list[i].urgency === NotificationUrgency.Critical) return true
        return false
    }
    onCriticalChanged: feed({ kind: "context" })

    // frames still to reach the screen before the black counts as shown.
    property int frames: 0

    function feed(event: var): void {
        const before = ctl.mode
        const out = Logic.wakeStep(ctl, event, {
            external: Quickshell.screens.some(s => !/^(eDP|LVDS|DSI)-/.test(s.name)),
            critical: critical
        })
        ctl = out.ctl
        if (ctl.mode !== before) {
            if (event.kind !== "shown") console.info("wake", JSON.stringify({ from: before, to: ctl.mode, by: event.line ?? event.kind }))
            // the second frame says the first was taken; dark screens take none.
            frames = ctl.mode === "sleeping" && event.kind === "line" ? 2 : ctl.mode === "darkGated" ? 1 : 0
        } else if (event.line === "sleep") {
            frames = 2
        }
        for (const fx of out.effects) run(fx)
    }

    function run(fx: var): void {
        switch (fx.kind) {
        case "send": if (helper.running) helper.write(fx.text + "\n"); break
        case "timer": timer.interval = fx.ms; timer.restart(); break
        case "cancel": timer.stop(); break
        case "suspend": suspender.running = true; break
        case "monitors": Quickshell.execDetached(["niri", "msg", "action", fx.on ? "power-on-monitors" : "power-off-monitors"]); break
        case "restart": restarter.interval = fx.ms; restarter.restart(); break
        }
    }

    function swapped(): void {
        if (frames > 0 && --frames === 0) feed({ kind: "shown" })
    }

    Timer { id: timer; onTriggered: gate.feed({ kind: "timer" }) }
    Timer { id: restarter; onTriggered: helper.running = true }
    // no frame comes (screens off, none attached): go on without it.
    Timer {
        interval: 400
        running: gate.frames > 0
        onTriggered: { gate.frames = 0; gate.feed({ kind: "shown" }) }
    }

    Process {
        id: helper
        running: true
        stdinEnabled: true
        command: ["quickshell-wake"]
        stdout: SplitParser { onRead: line => gate.feed({ kind: "line", line: line }) }
        stderr: SplitParser { onRead: line => console.warn(line) }
        // not onExited: a binary that can't start never exits.
        onRunningChanged: if (!running) gate.feed({ kind: "helperExited" })
    }
    Process {
        id: suspender
        command: ["systemctl", "suspend"]
        onExited: (code, status) => { if (code !== 0 || status !== 0) gate.feed({ kind: "suspendFailed" }) }
    }

    IpcHandler {
        target: "wake"

        function dark(): void {
            gate.feed({ kind: "dark" })
        }

        function read(): string {
            return JSON.stringify({ mode: gate.ctl.mode, ready: gate.ctl.ready, count: gate.ctl.count, prompt: gate.prompt })
        }
    }

    Variants {
        model: Quickshell.screens

        PanelWindow {
            id: win

            required property var modelData
            screen: modelData
            visible: gate.covered
            color: "black"
            anchors { top: true; bottom: true; left: true; right: true }
            exclusionMode: ExclusionMode.Ignore
            WlrLayershell.layer: WlrLayer.Overlay
            WlrLayershell.namespace: "quickshell-wake"

            Item {
                id: face
                anchors.fill: parent

                readonly property var win: Window.window
                Connections {
                    target: gate.covered ? face.win : null
                    ignoreUnknownSignals: true
                    function onFrameSwapped() { gate.swapped() }
                }
                // a still surface draws no frame unless asked.
                Connections {
                    target: gate
                    function onFramesChanged() { if (gate.frames > 0 && face.win) face.win.update() }
                }

                // where a tap counts: wake-gate.c `in_target`.
                Rectangle {
                    objectName: "target"
                    anchors.centerIn: parent
                    width: Math.min(parent.width, parent.height) / 2
                    height: width
                    radius: width / 2
                    color: "transparent"
                    border { width: 1; color: Design.Theme.t.bezelMuted }
                    visible: gate.asking && gate.ctl.touch
                }

                Column {
                    anchors.centerIn: parent
                    spacing: 16
                    visible: gate.asking

                    Row {
                        anchors.horizontalCenter: parent.horizontalCenter
                        spacing: 12
                        Repeater {
                            model: Logic.wakePresses
                            Rectangle {
                                required property int index
                                objectName: "dot" + index
                                readonly property bool filled: index < gate.ctl.count
                                width: 10
                                height: 10
                                radius: 5
                                color: filled ? Design.Theme.t.bezelForeground : "transparent"
                                border { width: 1; color: filled ? Design.Theme.t.bezelForeground : Design.Theme.t.bezelMuted }
                            }
                        }
                    }
                    Primitives.T {
                        objectName: "prompt"
                        anchors.horizontalCenter: parent.horizontalCenter
                        text: gate.prompt
                        size: "headline"
                        tone: "bezel"
                    }
                }
            }
        }
    }
}
