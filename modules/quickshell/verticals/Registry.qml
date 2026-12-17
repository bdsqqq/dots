// Registry.qml
// one provider per vertical, held at the shell root (shell.qml), outside the
// per-output hosts: screens share readbacks, nothing polls twice. every
// caller (views, ipc, later the launcher) goes through `invoke`, which runs
// Logic.js's one checked path. accepted ≠ applied: a request turns applied
// only when a newer provider readback matches it (docs/CONTROLS.md).
//
// views read `avail[id]` (loading | unavailable | ready + state) and
// `pendingFor(id)` / `failureFor(id)`.
//
// @prop supplied - optional { id: provider } replacing the real providers, for
//   fixtures and stubs. while set, the real providers aren't created: no I/O.

import QtQuick
import Quickshell

import ".." as Shell
import "Logic.js" as Logic

Scope {
    id: registry

    property var supplied: null
    readonly property var providers: supplied ?? ({ wifi: wifiLoader.item })
    property var avail: ({})
    property var book: Logic.emptyBook
    property int generation: 0

    // the real wi-fi provider, only when nothing is supplied.
    LazyLoader {
        id: wifiLoader
        active: registry.supplied === null
        Shell.NetworkModule {}
    }

    function adoptAll(): void {
        const next = {}
        let book2 = book
        for (const id of Logic.verticalIds()) {
            const p = providers[id]
            generation += 1
            next[id] = p ? Logic.adoptIn(id, p.readback, generation) : { status: "loading" }
            book2 = Logic.observeIn(book2, id, next[id])
        }
        avail = next
        book = book2
    }

    function adoptOne(id: string): void {
        const p = providers[id]
        if (!p) return
        generation += 1
        const a = Logic.adoptIn(id, p.readback, generation)
        const next = Object.assign({}, avail)
        next[id] = a
        avail = next
        book = Logic.observeIn(book, id, a)
    }

    // one Connections per provider: readback changes settle requests.
    Instantiator {
        model: Logic.verticalIds()
        delegate: Connections {
            required property string modelData
            target: registry.providers[modelData] ?? null
            ignoreUnknownSignals: true
            function onReadbackChanged() { registry.adoptOne(modelData) }
            function onFailed(reason) { registry.book = Logic.failRequest(registry.book, modelData, reason) }
        }
    }

    onProvidersChanged: adoptAll()
    Component.onCompleted: adoptAll()

    // only runs while something is pending.
    Timer {
        interval: 500
        repeat: true
        running: Logic.hasPending(registry.book)
        onTriggered: registry.book = Logic.expire(registry.book, Date.now())
    }

    function finish(begun: var): var {
        book = begun.book
        const d = begun.dispatch
        if (d) providers[d.vertical].dispatch(d.op, d.target)
        return begun.start
    }

    // views: a plain JS value as input. returns { accepted } | { error }.
    function invoke(id: string, op: string, input: var): var {
        return finish(Logic.invokeIn(book, id, op, input, avail[id] ?? { status: "loading" }, Date.now()))
    }

    // ipc: JSON text in, JSON text out.
    function invokeJson(id: string, op: string, text: string): string {
        return JSON.stringify(finish(Logic.invokeJson(book, id, op, text, avail[id] ?? { status: "loading" }, Date.now())))
    }

    function read(id: string): string {
        return JSON.stringify(Logic.readOut(book, id, avail[id]))
    }

    function status(request: string): string {
        return JSON.stringify(Logic.statusIn(book, request))
    }

    function has(id: string): bool {
        return Logic.verticalOf(id) !== undefined
    }

    function stateOf(id: string): var {
        const a = avail[id]
        return a && a.status === "ready" ? a.state : null
    }

    function pendingFor(id: string): var {
        return Logic.pendingOf(book, id) ?? null
    }

    function failureFor(id: string): var {
        return Logic.failureOf(book, id) ?? null
    }
}
