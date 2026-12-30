// a registry that answers at once and writes down what it is told.
import QtQml
import "Logic.js" as Logic
QtObject {
    property var calls: []
    property real cardHeight: 300
    // of every detail card there was.
    property var cardKeys: []
    property var ids: ["wifi", "bluetooth", "sound", "battery", "display", "mic", "night"]
    property var avail: ({ wifi: { status: "ready" }, bluetooth: { status: "ready" } })
    property var supplied: ({})
    property var displaysList: []
    property var niriState: null
    property string focusedOutput: ""
    property string displaysPrimary: "eDP-1"
    property var displaysPrompt: null
    property int displaysPromptLeft: 15
    function displaysRefreshDdc() {}
    function has(id) { return ids.indexOf(id) >= 0 || id === "displays" }
    function choices(source) { return [] }
    property var states: ({
        dnd: { on: false },
        wifi: { enabled: true, networks: [], current: null },
        sound: { bound: true, muted: false, volume: 50, current: "s", sinks: [{ id: "s", label: "speakers" }] }
    })
    // the real one (Sound.qml), for a test that gives it.
    property var sound: null
    function stateOf(id) { return id === "sound" && sound ? sound.state : states[id] ?? null }
    property var links: Logic.noLinks
    readonly property var barStatus: {
        const avail = {}
        for (const id of Object.keys(states)) avail[id] = { status: "ready", state: states[id] }
        return Logic.barStatus(avail, links)
    }
    function pendingFor(id) { return id === "sound" && sound ? sound.pending : null }
    function failureFor(id) { return null }
    function face(id) { return { on: true, summary: "on" } }
    function slot(id) { return { ready: true, symbol: "mic", title: id, summary: "on", on: true, toggle: { on: true, busy: false, asks: false, action: { op: "toggle", input: true } }, range: null, actions: [], action: null } }
    // what it refuses everything with, if set.
    property string refusal: ""
    function invoke(id, op, input) { calls = calls.concat([{ id: id, op: op, input: input }]); return refusal !== "" ? { error: refusal } : id === "sound" && sound ? sound.invoke(op, input) : { accepted: "x" } }
    function rangeCall(id, key, fraction) { return { op: "set", input: fraction } }
    function slotRangeCall(id, fraction) { return null }
    // what is held, "id key".
    property var held: []
    function hold(id, key, on) { held = held.filter(h => h !== id + " " + key).concat(on ? [id + " " + key] : []) }
    function sign(id) { return null }
    function gridText(id, mine, note) { return note }
    function failText(id, op, reason) { return reason }
    function wifiText(op, reason, hardware) { return reason }
    function needsCredentials(row) { return false }
    function titleOf(id) { return id }
    function attach(id, module) {}
    function detach(id, module) {}
}
