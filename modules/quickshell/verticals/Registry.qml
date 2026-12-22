// Registry.qml
// one provider per vertical, held at the shell root (shell.qml), outside the
// per-output hosts: screens share readbacks, nothing polls twice. every
// caller (views, ipc, later the launcher) goes through `invoke`, which runs
// Logic.js's one checked path. accepted ≠ applied: a request turns applied
// only when a newer provider readback matches it (docs/CONTROLS.md).
//
// views read `avail[id]` (loading | unavailable | ready + state) and
// `pendingFor(id)` / `failureFor(id)`. a view listing a vertical's rows
// calls `hold(id, key, true)` while visible and `false` when it goes, so the
// provider keeps discovery (wi-fi's scanner) on only while someone looks.
// providers keep state across restarts through `saved(id)` / `save(id, patch)`.
//
// every book change goes through `commit`, which tells providers which
// requests settled so they drop per-request watchers; driver failures name
// their request id, so a late failure never lands on a newer request.
//
// @prop supplied - optional { id: provider } replacing the real providers, for
//   fixtures and stubs. while set, the real providers aren't created: no I/O.
//
// bluetooth, display and battery read modules that still poll on their own
// (BluetoothModule, BrightnessModule, BatteryModule live in each control
// center); a control center hands its instances over with `attach(id, module)`
// and the first one attached is read; when it detaches, the next remaining
// one takes over. sound reads Pipewire directly.

import QtQuick
import Quickshell
import Quickshell.Io

import ".." as Shell
import "Logic.js" as Logic

Scope {
    id: registry

    property var supplied: null
    readonly property var providers: supplied ?? ({
        wifi: wifiLoader.item,
        bluetooth: bluetoothProvider,
        sound: soundLoader.item,
        display: displayProvider,
        battery: batteryProvider,
        displays: displaysProvider,
        media: mediaLoader.item,
        mic: micLoader.item,
        dnd: dndLoader.item,
        rotate: rotateLoader.item,
        night: nightLoader.item,
        awake: awakeLoader.item,
        record: recordLoader.item,
        tailscale: tailscaleLoader.item,
        syncthing: syncthingLoader.item
    })
    // the verticals that exist: a slot naming any other isn't drawn.
    readonly property var ids: Logic.verticalIds()
    property var avail: ({})
    property var book: Logic.emptyBook
    // the only writer of `book` after start: releases settled requests' watchers.
    function commit(next: var): void {
        const done = Logic.settledBetween(book, next)
        book = next
        for (const request of done) {
            const r = Logic.statusIn(next, request)
            const p = r && r.vertical ? providers[r.vertical] : null
            if (p && p.settled) p.settled(request)
        }
    }
    property int generation: 0

    // the real wi-fi provider, only when nothing is supplied.
    LazyLoader {
        id: wifiLoader
        active: registry.supplied === null
        Shell.NetworkModule {}
    }

    BluetoothProvider { id: bluetoothProvider }
    DisplayProvider { id: displayProvider }
    BatteryProvider { id: batteryProvider }
    // niri outputs + the rules file; runs nothing with supplied providers.
    DisplaysProvider {
        id: displaysProvider
        driver: registry.supplied === null
        registry: registry
    }
    LazyLoader {
        id: soundLoader
        active: registry.supplied === null
        SoundProvider {}
    }

    // this registry, for the providers below: each LazyLoader's content is its
    // own component, where `registry: registry` reads the provider's own
    // (null) property instead of this id.
    readonly property var shared: registry
    // docs/CONTROLS-2.md's verticals: a stub's provider is never created, a
    // built one only without supplied providers.
    function creates(id: string): bool {
        return supplied === null && Logic.verticalOf(id) !== undefined
    }
    LazyLoader { id: mediaLoader; active: registry.creates("media"); MediaProvider { registry: shared } }
    LazyLoader { id: micLoader; active: registry.creates("mic"); MicProvider { registry: shared } }
    LazyLoader { id: dndLoader; active: registry.creates("dnd"); DndProvider { registry: shared } }
    LazyLoader { id: rotateLoader; active: registry.creates("rotate"); RotateProvider { registry: shared } }
    LazyLoader { id: nightLoader; active: registry.creates("night"); NightProvider { registry: shared } }
    LazyLoader { id: awakeLoader; active: registry.creates("awake"); AwakeProvider { registry: shared } }
    LazyLoader { id: recordLoader; active: registry.creates("record"); RecordProvider { registry: shared } }
    LazyLoader { id: tailscaleLoader; active: registry.creates("tailscale"); TailscaleProvider { registry: shared } }
    LazyLoader { id: syncthingLoader; active: registry.creates("syncthing"); SyncthingProvider { registry: shared } }

    // control centers' module instances, per id, in attach order: the first
    // one is read; detaching it promotes the next.
    property var attached: ({ bluetooth: [], display: [], battery: [] })
    function providerFor(id: string): var {
        return id === "bluetooth" ? bluetoothProvider : id === "display" ? displayProvider : id === "battery" ? batteryProvider : null
    }
    function attach(id: string, module: var): void {
        const p = providerFor(id)
        if (!p || !module) return
        const list = attached[id].filter(m => m !== module)
        list.push(module)
        setAttached(id, list)
    }
    function detach(id: string, module: var): void {
        const p = providerFor(id)
        if (!p) return
        setAttached(id, attached[id].filter(m => m !== module && m !== null))
    }
    function setAttached(id: string, list: var): void {
        const next = Object.assign({}, attached)
        next[id] = list
        attached = next
        const head = list.length > 0 ? list[0] : null
        const p = providerFor(id)
        if (p.source !== head) p.source = head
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
        commit(book2)
    }

    function adoptOne(id: string): void {
        const p = providers[id]
        if (!p) return
        generation += 1
        const a = Logic.adoptIn(id, p.readback, generation)
        const next = Object.assign({}, avail)
        next[id] = a
        avail = next
        commit(Logic.observeIn(book, id, a))
    }

    // one Connections per provider: readback changes settle requests.
    Instantiator {
        model: Logic.verticalIds()
        delegate: Connections {
            required property string modelData
            target: registry.providers[modelData] ?? null
            ignoreUnknownSignals: true
            function onReadbackChanged() { registry.adoptOne(modelData) }
            function onFailed(request, reason) { registry.commit(Logic.failRequest(registry.book, request, reason)) }
        }
    }

    onProvidersChanged: adoptAll()
    Component.onCompleted: {
        if (supplied !== null) keepSaved(Logic.savedRead(savedNow.book, null))
        adoptAll()
    }

    // only runs while something is pending.
    Timer {
        interval: 500
        repeat: true
        running: Logic.hasPending(registry.book)
        onTriggered: registry.commit(Logic.expire(registry.book, Date.now()))
    }

    function finish(begun: var): var {
        const before = begun.dispatch ? avail[begun.dispatch.vertical] : null
        book = begun.book // only adds a request; nothing settles here
        const d = begun.dispatch
        // a provider with `begin` also gets the input and the state it was
        // checked against (displays: what a revert goes back to).
        if (d && providers[d.vertical].begin) providers[d.vertical].begin(d.request, d.op, d.input, d.target, before)
        else if (d) providers[d.vertical].dispatch(d.request, d.op, d.target)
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

    // ---- what verticals keep across a restart (store.ts): one file, this
    // the only reader and writer. a provider binds to `saved(id)` ({} until
    // something is saved) and patches its own part with `save`; act on it
    // once `savedReady`. a hand edit shows up in `saved` too. with supplied
    // providers it stays in memory.
    // the book, where changing it notifies nobody: a provider may save from
    // its own binding or change handler. showSaved tells them, later.
    readonly property var savedNow: ({ book: Logic.savedEmpty })
    property var savedAll: ({})
    property bool savedReady: false
    function saved(id: string): var {
        void savedAll // what a binding waits on
        return savedNow.book.all[id] ?? {}
    }
    function save(id: string, patch: var): void {
        keepSaved(Logic.savedPatch(savedNow.book, id, patch))
    }
    function keepSaved(next: var): void {
        if (next.broken !== "" && next.broken !== savedNow.book.broken)
            console.warn("controls: can't use " + savedFile.path + ", not writing over it: " + next.broken)
        savedNow.book = next
        Qt.callLater(registry.showSaved)
        // later, too: FileView drops what is started from inside its signals.
        Qt.callLater(registry.stepSaved)
    }
    function showSaved(): void {
        if (savedAll !== savedNow.book.all) savedAll = savedNow.book.all
        if (savedNow.book.ready) savedReady = true
    }
    function stepSaved(): void {
        if (supplied !== null || savedSettle.running) return
        const next = Logic.savedNext(savedNow.book)
        savedNow.book = next.book
        if (next.read) savedFile.reload()
        else if (next.text !== "") savedFile.setText(next.text)
    }
    // editors save in bursts (truncate, write, rename): read once it settles.
    Timer {
        id: savedSettle
        interval: 100
        onTriggered: registry.stepSaved()
    }
    FileView {
        id: savedFile
        path: registry.supplied !== null ? "" : (Quickshell.env("XDG_STATE_HOME") || Quickshell.env("HOME") + "/.local/state") + "/quickshell/controls.json"
        blockLoading: false
        blockWrites: false
        atomicWrites: true
        watchChanges: true
        printErrors: false
        onFileChanged: {
            savedSettle.restart()
            registry.keepSaved(Logic.savedTouched(registry.savedNow.book))
        }
        onLoaded: registry.keepSaved(Logic.savedRead(registry.savedNow.book, text()))
        onLoadFailed: error => registry.keepSaved(error === FileViewError.FileNotFound
            ? Logic.savedRead(registry.savedNow.book, null)
            : Logic.savedUnread(registry.savedNow.book, FileViewError.toString(error)))
        onSaved: {
            savedSettle.restart()
            registry.keepSaved(Logic.savedWritten(registry.savedNow.book, true))
        }
        onSaveFailed: error => {
            console.warn("controls: can't write " + path + ": " + FileViewError.toString(error))
            registry.keepSaved(Logic.savedWritten(registry.savedNow.book, false))
        }
    }

    // keep a vertical's reads on while `key` (a view) needs them. a plain
    // key lists its rows (discovery: wi-fi's scanner); a "card:" one only
    // shows its state, on a tile or in the group's card.
    function hold(id: string, key: string, on: bool): void {
        const p = providers[id]
        if (p && p.hold) p.hold(key, on)
    }

    function wifiText(op: string, reason: string, hardware: bool): string {
        return Logic.wifiText(op, reason, hardware)
    }

    function detailRun(prev: var, action: var, choice: bool, result: var, prior: var): var {
        return Logic.detailRun(prev, action, choice, result, prior)
    }

    function detailSettled(phase: string, live: bool): var {
        return Logic.detailSettled(phase, live)
    }

    // a grid header's line: its refusal note, else its own request's failure.
    function gridText(id: string, mine: string, note: string): string {
        return Logic.gridText(book, id, mine, note, stateOf(id))
    }

    // what a view says about a refused or failed request of `id`.
    function failText(id: string, op: string, reason: string): string {
        return Logic.failText(id, op, reason, stateOf(id))
    }

    function needsCredentials(row: var): bool {
        return Logic.wifiNeedsCredentials(row)
    }

    // ---- detail cards (controls/DetailCard.qml): plain view models.
    // `scope`: a sub-page (displays: one connector's page), "" for none.
    function detail(id: string, note: var, seen: string, scope: var): var {
        return Logic.detailOf(book, id, avail[id], note, seen, typeof scope === "string" ? scope : "")
    }
    function rangeCall(id: string, key: string, fraction: real, scope: var): var {
        return Logic.rangeCall(id, key, avail[id], fraction, typeof scope === "string" ? scope : "")
    }
    // the launcher's live options for a vertical's "choose" command.
    function choices(id: string): var {
        return Logic.choicesOf(id, avail[id])
    }
    function face(id: string): var {
        return Logic.faceOf(id, avail[id])
    }
    // a tile's view model (controlcenter/Slot.qml), null for an unknown id;
    // and its slider let go at `fraction` of the range, as a call.
    function slot(id: string): var {
        return Logic.slotOf(book, id, avail[id])
    }
    function slotRangeCall(id: string, fraction: real): var {
        return Logic.slotRangeCall(id, avail[id], fraction)
    }
    // ---- displays: the tile and the revert prompt (verticals/displays.ts).
    readonly property var displaysPrompt: providers.displays ? (providers.displays.revert ?? null) : null
    readonly property int displaysPromptLeft: providers.displays ? (providers.displays.revertLeft ?? 0) : 0
    readonly property bool displaysTile: Logic.displaysTileShown(avail["displays"])
    // the displays list card's rows and the brightness tile's display (the primary).
    readonly property var displaysList: Logic.displaysList(avail["displays"])
    readonly property var displaysTileInfo: Logic.displaysTile(avail["displays"])
    // the primary display's connector, "" while unknown: shell popups open there.
    readonly property string displaysPrimary: displaysTileInfo ? displaysTileInfo.output : ""
    // the list card opened: re-read external brightness once (no polling).
    function displaysRefreshDdc(): void { if (providers.displays && providers.displays.refreshDdc) providers.displays.refreshDdc() }
    // the swap tile's question when its tap would turn the built-in off; null: swap at once.
    readonly property var displaysSwapConfirm: Logic.displaysSwapConfirm(avail["displays"])
    function displaysKeep(): void { if (providers.displays) providers.displays.keep() }
    function displaysRevert(): void { if (providers.displays) providers.displays.revertNow() }

    function titleOf(id: string): string {
        const v = Logic.verticalOf(id)
        return v ? v.title : id
    }
}
