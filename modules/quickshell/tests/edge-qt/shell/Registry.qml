// a registry that answers at once and writes down what it is told.
import QtQml
QtObject {
    property var calls: []
    property real cardHeight: 300
    property var ids: ["wifi", "bluetooth", "sound", "battery", "display", "mic"]
    property var avail: ({ wifi: { status: "ready" }, bluetooth: { status: "ready" } })
    property var supplied: ({})
    property var displaysList: null
    readonly property var states: ({
        wifi: { enabled: true, networks: [], current: null },
        sound: { bound: true, muted: false, volume: 50, current: "s", sinks: [{ id: "s", label: "speakers" }] }
    })
    function stateOf(id) { return states[id] ?? null }
    function pendingFor(id) { return null }
    function failureFor(id) { return null }
    function face(id) { return { on: true, summary: "on" } }
    function slot(id) { return { ready: true, symbol: "mic", title: id, summary: "on", on: true, toggle: { on: true, busy: false, asks: false, action: { op: "toggle", input: true } }, range: null, actions: [], action: null } }
    function invoke(id, op, input) { calls = calls.concat([{ id: id, op: op, input: input }]); return { accepted: "x" } }
    function rangeCall(id, key, fraction) { return { op: "set", input: fraction } }
    function slotRangeCall(id, fraction) { return null }
    function hold(id, key, on) {}
    function gridText(id, mine, note) { return note }
    function failText(id, op, reason) { return reason }
    function wifiText(op, reason, hardware) { return reason }
    function needsCredentials(row) { return false }
    function titleOf(id) { return id }
    function attach(id, module) {}
    function detach(id, module) {}
}
