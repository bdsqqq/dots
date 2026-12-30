import QtQuick
import QtTest
import "design" as Design

TestCase {
    name: "Workspaces"
    Design.Probe { id: probe }
    NiriState { id: niri; compositor: probe }
    SignalSpy { id: reload; target: probe; signalName: "configLoaded" }

    function test_stream() {
        const socket = niri._socket
        verify(probe.streamUp)
        socket.parser.read('{"Unknown":{"title":"ConfigLoaded"}}')
        compare(reload.count, 0)
        socket.parser.read('{"ConfigLoaded":{"failed":false}}')
        compare(reload.count, 1)
        compare(probe.pending, "replay")
        socket.parser.read('{"ConfigLoaded":{"failed":true}}')
        compare(reload.count, 2)
        compare(probe.pending, "reload")
        probe.supported = true
        socket.connected = false
        verify(!probe.supported && !probe.streamUp)
        socket.connected = true
        verify(probe.streamUp && !probe.replayed)
    }
    WorkspaceLabels { id: labels; niriState: niri }

    property var replies: []
    Component {
        id: readOutputs
        NiriOutputs { path: "/mock/niri"; onResult: event => replies.push(event) }
    }

    function test_outputRequests() {
        const first = readOutputs.createObject(this, { generation: 1 })
        compare(first.requests, ['"Outputs"\n'])
        first.parser.read('{"Ok":{"Outputs":{"DP-1":{"name":"DP-1"}}}}')
        first.connected = false
        compare(replies.length, 1)
        compare(replies[0], { kind: "read", ok: true, outputs: { "DP-1": { name: "DP-1" } }, gen: 1 })

        for (const bad of ['{', '{"Err":"gone"}', '{"Ok":"Handled"}', '{"Ok":{"Outputs":[]}}']) {
            const next = readOutputs.createObject(this, { generation: 2 })
            next.parser.read(bad)
            next.error("disconnected")
            compare(replies[replies.length - 1], { kind: "read", ok: false, gen: 2 })
        }
        const timed = readOutputs.createObject(this, { generation: 3 })
        timed.timeout.triggered()
        timed.parser.read('{"Ok":{"Outputs":{}}}')
        compare(replies[5], { kind: "read", ok: false, gen: 3 })
        compare(replies.length, 6)
    }

    function test_oneWayStream() {
        const socket = niri._socket
        const send = event => socket.parser.read(JSON.stringify(event))
        const model = labels.workspaces
        const row = labels.children[0]
        const ws = (id, idx, output, active, focus) => ({ id, idx, output, is_active: active, is_focused: focus })
        // After Handled the server writes only events, never another reply.
        send({ Ok: "Handled" })
        const spaces = [ws(8, 2, "B", false, false), ws(7, 1, "B", true, false), ws(5, 1, "A", true, true)]
        send({ WorkspacesChanged: { workspaces: spaces } })
        compare(model.count, 3)
        compare(model.get(0).id, 5)
        const first = row.children[0], last = row.children[2]
        compare(first.tone, "fg")
        // Both outputs have index 1. Tap B's while A is focused.
        socket.path = "/mock/niri"
        row.children[1].children[0].clicked(null)
        const request = findChild(niri, '{"Action":{"FocusWorkspace":{"reference":{"Id":7}}}}\n')
        verify(request !== null)
        compare(request.path, socket.path)
        ignoreWarning("NiriState: focus workspace 7 gone")
        request.parser.read('{"Err":"gone"}')
        send({ WorkspaceActivated: { id: 8, focused: false } })
        verify(model.get(0).isActive && model.get(0).isFocused)
        verify(!model.get(1).isActive && model.get(2).isActive)
        compare(last.tone, "muted")
        send({ WorkspaceActivated: { id: 8, focused: true } })
        compare(first.tone, "muted")
        compare(last.tone, "fg")
        verify(model.get(0).isActive && model.get(2).isActive)
        send({ WorkspacesChanged: { workspaces: spaces } })
        compare(row.children[0], first)
        compare(row.children[2], last)
        compare(first.tone, "fg")
        send({ WorkspacesChanged: { workspaces: [ws(8, 1, "A", true, true), ws(5, 2, "A", false, false)] } })
        compare(model.count, 2)
        compare(row.children[0], last)
        compare(last.text, "[1]")
        compare(row.children[1], first)
        compare(first.text, "[2]")
        compare(socket.requests, ['"EventStream"\n'])
    }
}
