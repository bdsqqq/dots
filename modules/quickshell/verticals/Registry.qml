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
import "../primitives/FrameLogic.js" as Events

Scope {
    id: registry

    property var supplied: null
    // NiriState.qml, for what is focused (auto-rotate); null: never known.
    property var niriState: null
    // niri's focused output (shell.qml), "" while unknown: what record takes.
    property string focusedOutput: ""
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
    // one property per vertical, so a change is news only to who reads that one:
    // a map would redraw every tile for each. undeclared ids read undefined.
    component Cells: QtObject {
        property var wifi
        property var bluetooth
        property var sound
        property var display
        property var battery
        property var displays
        property var media
        property var mic
        property var dnd
        property var rotate
        property var night
        property var awake
        property var record
        property var tailscale
        property var syncthing
    }
    readonly property Cells avail: Cells {}
    property var book: Logic.emptyBook
    // each vertical's part of `book`, for views: the same object until it changes.
    readonly property Cells books: Cells {}
    onBookChanged: {
        for (const id of ids) {
            const next = Logic.bookOf(books[id], book, id)
            if (next !== books[id]) books[id] = next
        }
    }
    // the only writer of `book` after start: releases settled requests' watchers,
    // then sends what waited for one of them (vertical.ts `during`).
    function commit(next: var): void {
        const done = Logic.settledBetween(book, next)
        book = next
        for (const request of done) {
            const r = Logic.statusIn(next, request)
            const p = r && r.vertical ? providers[r.vertical] : null
            if (p && p.settled) p.settled(request)
        }
        tell(() => told(done, next))
        for (const request of done) {
            const id = next.requests.find(q => q.id === request)?.vertical
            const waited = id ? Logic.resumeIn(book, id, avail[id], Date.now()) : null
            if (!waited) continue
            commit(waited.book)
            if (waited.dispatch) send(waited.dispatch, avail[id])
        }
    }
    // a provider with `begin` also gets the input and the state it was
    // checked against (displays: what a revert goes back to).
    function send(d: var, before: var): void {
        const p = providers[d.vertical]
        if (p.begin) p.begin(d.request, d.op, d.input, d.target, before)
        else p.dispatch(d.request, d.op, d.target)
    }
    // ---- one event per request (../primitives/events.ts), and per refusal. a
    // slider asks once, when it is let go (controls/Slider.qml).
    // request id → its EventRun: under way, so a reload ends it too.
    readonly property var asking: ({})
    // whoever asked gets the answer, whatever becomes of its event.
    function tell(what: var): void {
        try { what() } catch (e) { console.warn("controls: no event: " + e) }
    }
    function told(done: var, now: var): void {
        for (const request of done) {
            const r = now.requests.find(q => q.id === request)
            if (r) report(r, r.phase === "applied" ? "" : r.reason ?? "driver", Logic.requestContext(r.vertical, r.op, r.input, r.target, null))
        }
    }
    // `r`: the request, or null for one that was refused. `what`: Logic.requestContext.
    function report(r: var, reason: string, what: var): void {
        const outcome = reason === "" ? "succeeded" : reason === "unchanged" || reason === "replaced" ? "skipped" : "failed"
        // the driver's own words, if it had any.
        const provider = outcome === "failed" && r ? providers[r.vertical] : null
        const values = { reasonCode: reason, error: provider?.failedWhy ?? "" }
        if (provider && "failedWhy" in provider) provider.failedWhy = ""
        const run = r ? asking[r.id] : undefined
        if (run) {
            delete asking[r.id]
            run.finish(outcome, values)
        } else Events.recordEvent("control.change", "interactive", outcome, r ? Date.now() - r.at : 0, what, values)
    }
    function reportBegun(begun: var, before: var): void {
        // a late word about an older request isn't about this one.
        const provider = begun.dispatch ? providers[begun.dispatch.vertical] : null
        if (provider && "failedWhy" in provider) provider.failedWhy = ""
        const r = begun.book.requests.find(q => q.id === begun.start.accepted)
        if (!r) return
        const what = Logic.requestContext(r.vertical, r.op, r.input, r.target, before)
        if (r.phase === "applied") report(r, "unchanged", what)
        // the driver may have said no already.
        else if (book.requests.some(q => q.id === r.id && q.phase === "pending"))
            asking[r.id] = Events.beginEvent("control.change", "interactive", what, Date.now() - r.at)
    }
    property int generation: 0

    // the real wi-fi provider, only when nothing is supplied.
    LazyLoader {
        id: wifiLoader
        active: registry.supplied === null
        Shell.NetworkModule {}
    }

    BluetoothProvider { id: bluetoothProvider }
    DisplayProvider {
        id: displayProvider
        registry: shared.supplied === null ? shared : null
    }
    // the motion and light sensors, one process for whoever is on.
    readonly property alias sensors: sensorsProvider
    SensorsProvider {
        id: sensorsProvider
        driver: registry.supplied === null
    }
    BatteryProvider {
        id: batteryProvider
        registry: shared.supplied === null ? shared : null
    }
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
        for (const id in next) avail[id] = next[id]
        commit(book2)
    }

    function adoptOne(id: string): void {
        const p = providers[id]
        if (!p) return
        generation += 1
        const a = Logic.adoptIn(id, p.readback, generation)
        avail[id] = a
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
        if (supplied !== null) readSaved({})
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
        const asked = begun.book.requests.find(q => q.id === begun.start.accepted), state = asked ? stateOf(asked.vertical) : null
        commit(begun.book) // what it replaced ends here
        if (begun.dispatch) send(begun.dispatch, before)
        tell(() => reportBegun(begun, state))
        return begun.start
    }

    // a provider that rests while nobody looks (media) or gathers a burst
    // (wi-fi) catches up first.
    // before reading `book`, never inside a binding: this may write both.
    function catchUp(id: string): void {
        const p = providers[id]
        if (p && p.refresh) p.refresh()
    }

    // views: a plain JS value as input. returns { accepted } | { error }.
    function invoke(id: string, op: string, input: var): var {
        catchUp(id)
        const start = finish(Logic.invokeIn(book, id, op, input, avail[id] ?? { status: "loading" }, Date.now(), avail))
        if (start.error) tell(() => report(null, start.error, Logic.requestContext(id, op, input, null, stateOf(id))))
        return start
    }

    // ipc: JSON text in, JSON text out.
    function invokeJson(id: string, op: string, text: string): string {
        catchUp(id)
        const start = finish(Logic.invokeJson(book, id, op, text, avail[id] ?? { status: "loading" }, Date.now(), avail))
        // over ipc both are anybody's text until they name something.
        if (start.error) tell(() => report(null, start.error, { vertical: has(id) ? id : "unknown", action: Logic.verticalOf(id)?.ops[op] ? op : "unknown" }))
        return JSON.stringify(start)
    }

    function read(id: string): string {
        catchUp(id)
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

    // the icons beside the bar's clock (bar.ts).
    readonly property var barStatus: Logic.barStatus(avail, providers.wifi?.links ?? Logic.noLinks)

    function pendingFor(id: string): var {
        return Logic.pendingOf(books[id] ?? Logic.emptyBook, id) ?? null
    }

    function failureFor(id: string): var {
        return Logic.failureOf(books[id] ?? Logic.emptyBook, id) ?? null
    }

    // ---- what verticals keep across a restart (store.ts): one file only the
    // shell writes, read once. a provider binds to `saved(id)` ({} until
    // something is saved) and patches its own part with `save`; act on it
    // once `savedReady`. with supplied providers it stays in memory.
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
        savedNow.book = Logic.savedPatch(savedNow.book, id, patch)
        Qt.callLater(registry.showSaved)
        writeSaved()
    }
    function showSaved(): void {
        if (savedAll !== savedNow.book.all) savedAll = savedNow.book.all
    }
    function readSaved(disk: var): void {
        savedNow.book = Logic.savedRead(savedNow.book, disk)
        Qt.callLater(registry.savedDone)
    }
    // later: FileView drops what is started from inside its signals.
    function savedDone(): void {
        showSaved()
        savedReady = true
        writeSaved()
    }
    function writeSaved(): void {
        if (supplied !== null) return
        const next = Logic.savedNext(savedNow.book)
        savedNow.book = next.book
        if (next.text !== "") savedFile.setText(next.text)
    }
    // a reload builds this registry before it deletes the last one, whose
    // flush (below) comes first only if the read waits for the event loop.
    Timer {
        interval: 1
        running: registry.supplied === null
        onTriggered: savedFile.path = (Quickshell.env("XDG_STATE_HOME") || Quickshell.env("HOME") + "/.local/state") + "/quickshell/controls.json"
    }
    FileView {
        id: savedFile
        blockWrites: false
        atomicWrites: true
        printErrors: false
        onLoaded: {
            const got = Logic.savedParse(text())
            if ("error" in got) savedAside.move(got.error)
            else registry.readSaved(got.all)
        }
        onLoadFailed: error => {
            if (error === FileViewError.FileNotFound) registry.readSaved({})
            else savedAside.move(FileViewError.toString(error))
        }
        // "saved" isn't proof: FileView also says it when the final rename
        // failed (it only logs that), so the file may still hold the last text.
        onSaved: {
            registry.savedNow.book = Logic.savedWritten(registry.savedNow.book, true)
            Qt.callLater(registry.writeSaved)
        }
        onSaveFailed: error => {
            console.warn("controls: can't write " + path + ", the next save tries again: " + FileViewError.toString(error))
            registry.savedNow.book = Logic.savedWritten(registry.savedNow.book, false)
        }
    }
    // a file we can't use moves to controls.json.broken (an older one is kept,
    // numbered) and the shell starts from nothing. until it has moved, or if
    // it can't, saves stay in memory: nothing writes over it.
    Process {
        id: savedAside
        function move(why: string): void {
            console.warn("controls: can't use " + savedFile.path + ", moving it to .broken: " + why)
            command = ["mv", "-T", "--backup=numbered", savedFile.path, savedFile.path + ".broken"]
            running = true
            Qt.callLater(registry.savedDone)
        }
        onExited: code => {
            if (code === 0) registry.readSaved({})
            else console.warn("controls: can't move " + savedFile.path + ", saves won't outlive the shell")
        }
    }
    // the shell reloads or quits: finish the running write, then what's left.
    // SIGTERM (systemctl stop) never gets here: a write still running is lost.
    Component.onDestruction: {
        savedFile.waitForJob()
        savedFile.blockWrites = true
        writeSaved()
    }

    // keep a vertical's reads on while `key` (a view) needs them. a plain
    // key lists its rows (discovery: wi-fi's scanner); a "card:" one only
    // shows its state, on a tile or in the group's card, and can wait a little
    // (watch.ts watchTiles).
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
        return Logic.gridText(books[id] ?? Logic.emptyBook, id, mine, note, stateOf(id))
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
        return Logic.detailOf(books[id] ?? Logic.emptyBook, id, avail[id], note, seen, typeof scope === "string" ? scope : "")
    }
    function rangeCall(id: string, key: string, fraction: real, scope: var): var {
        return Logic.rangeCall(id, key, avail[id], fraction, typeof scope === "string" ? scope : "")
    }
    // the launcher's live options for a vertical's "choose" command.
    // `source`: "<id>", or "<id>:<list>" for a vertical with several.
    function choices(source: string): var {
        const id = source.split(":")[0]
        return Logic.choicesOf(id, avail[id], source.slice(id.length + 1))
    }
    function face(id: string): var {
        return Logic.faceOf(id, avail[id])
    }
    // a tile's view model (controlcenter/Slot.qml), null for an unknown id;
    // and its slider let go at `fraction` of the range, as a call.
    function slot(id: string): var {
        return Logic.slotOf(books[id] ?? Logic.emptyBook, id, avail[id])
    }
    // a hosted vertical's mark on its host's tile (controls/Signs.qml).
    function sign(id: string): var {
        return Logic.signOf(id, avail[id])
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
    // the line beside the auto-brightness switch.
    function displayAutoNote(auto: var): string { return Logic.autoNote(auto) }
    function displaysKeep(): void { if (providers.displays) providers.displays.keep() }
    function displaysRevert(): void { if (providers.displays) providers.displays.revertNow() }

    function titleOf(id: string): string {
        const v = Logic.verticalOf(id)
        return v ? v.title : id
    }
}
