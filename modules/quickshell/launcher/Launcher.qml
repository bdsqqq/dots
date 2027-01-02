// Launcher.qml
// touch-first launcher: apps plus system actions, searched with match-sorter
// ranking, some actions taking a second step (pick a value, confirm).
// why: the list has to scroll by touch on the handheld. this reuses
//      the shell's own frames and tokens so it looks like the rest of it.
//
// liquid glass, drawn by niri in the frame of what is behind it
// (../primitives/NiriGlass.qml), or where it can't over a snapshot of the output,
// taken as the window maps (../primitives/GlassBackdrop.qml): one rounded card with the search field and
// the results in it. pulled out of the top edge it is a droplet under the finger,
// black at the bezel and glass at its end, which tears off and grows into the
// card around where it is (droplet.ts): one body, one pass and one glass all
// along. opened any other way it grows in place, or out of the bar's icon, in
// that same glass: black at its top, see-through at its bottom. dismissed, it is gone in
// 120ms, and a pull never waits for that. the field
// and back button are flat light fills on it, never a second glass: apple
// avoids glass on glass (wwdc25 219). until a snapshot it needs lands the panel
// is transparent and takes no taps, but it already has keyboard focus, so
// typing and escape work from the first frame; only activation waits.
//
// all ranking and "what does this row do" lives in results.ts/commands.ts
// (compiled to LauncherLogic.js); this file only supplies live data (apps,
// audio sinks), renders rows, and performs the action a row carries.
//
// lives on the overlay layer so it opens above fullscreen games; niri covers
// the top layer with focused fullscreen windows.
//
// @prop isOpen - controlled by the shell; the launcher never opens itself
// @prop slide - read-only: its primitives/Slide.qml, for the edge to pull
// @prop mapped - read-only: open, or playing its exit
// @prop following, ended() - a finger swiping down lisgd's edge on the open
//   launcher (primitives/EdgePull.qml): nothing comes of it here
// @fn forceUnmap() - unmap a closing launcher now (the shell's settle watchdog)
// @fn renew() - about to open: unmap one still leaving that this one can't turn
//   around (one from the edge, with no finger on it)
// @signal unmapped - the window left the screen (the shell's settle waits for it)
// @prop asked - the bar's icon that asked for it, as a rect on the output, or
//   null: any other way
// @prop trigger - read-only: `asked` as it mapped. it grows out of that, hangs
//   below it, and goes back into it, also when asked for again on its way out
// @prop requestedQuery - prefilled search text (ipc `launcher search`)
// @prop holes - what others take on this output (../primitives/Cover.qml)
// @prop keyboardYield - the display revert prompt has the keyboard (../shell.qml)
// @prop registry - verticals/Registry.qml, for the choices verticals supply
// @prop runner - Runner.qml, which runs the commands
// @signal closeRequested - escape at the root, backdrop tap, or after an action ran

import QtQuick
import Quickshell
import Quickshell.Services.Pipewire
import Quickshell.Wayland
import "../design" as Design
import "../controlcenter/GridLogic.js" as Goo
import "../primitives" as Primitives
import "../primitives/FrameLogic.js" as Frames
import "../symbols" as Symbols
import "LauncherLogic.js" as Logic

PanelWindow {
    id: root

    // PanelWindow's own; a second one would leave the window's unset.
    required screen
    property bool isOpen: false
    // text to start with when opened (or changed while open), from ipc.
    property string requestedQuery: ""
    property var asked: null
    property var trigger: null
    property var holes: []
    property bool keyboardYield: false
    // ../verticals/Registry.qml: verticals' choices for their own commands.
    property var registry: null
    property var runner: null

    signal closeRequested
    signal unmapped
    signal ended

    readonly property alias slide: motion
    readonly property alias contacts: fingers.fingers
    readonly property alias mapped: motion.mapped
    readonly property alias following: watch.following
    function forceUnmap(): void { motion.forceUnmap() }
    // the drop's place and glass are not for one asked for by name: what is left
    // of either is finished.
    function renew(): void { if (dropped && motion.pull === null) motion.forceUnmap() }

    // it came out of the edge: it stays where it tore off, in the drop's glass.
    property bool dropped: false
    // and has settled there as the panel; until then it is poured.
    property bool whole: false
    readonly property bool poured: dropped && !whole
    property bool torn: false
    // closed as a panel, not put back as a drop: it fades where it is.
    property bool dismissed: false
    // the rows cost a first drawing (with the glass ~100ms on lgo-z2e): the first
    // drop has it while it hangs, unseen, not as it tears off.
    property bool warm: false
    // where the finger has the drop.
    property real dropX: 0
    readonly property bool pouring: poured && torn && revealed
    // niri needs no snapshot, so there is nothing to wait for.
    readonly property bool drawnByNiri: glass.drawnByNiri
    // if niri stops drawing it, the shell goes on at once, black until its capture
    // lands: what has been seen doesn't go, with the keys still its own.
    property bool seenByNiri: false
    readonly property bool byNiriNow: drawnByNiri && visible
    onByNiriNowChanged: if (byNiriNow) seenByNiri = true
    onVisibleChanged: if (!visible) seenByNiri = false
    readonly property bool revealed: drawnByNiri || seenByNiri ? visible : snapshot.revealed
    // a frame with some of it was on screen, if only its drop: only then a key may run
    // anything. what is typed before goes into the field all the same.
    property bool drawn: false
    // frames with some so far. the swap that is told of may be of the one before.
    property int framed: 0
    onRevealedChanged: if (!revealed) {
        drawn = false
        framed = 0
    }
    Connections {
        target: root.revealed && !root.drawn ? stack.Window.window : null
        function onAfterAnimating(): void { if (root.shownInPlace > 0) root.framed++ }
        function onFrameSwapped(): void {
            if (root.framed > 1) root.drawn = true
            else if (root.framed > 0) target.update()
        }
    }
    onPouringChanged: if (poured) morph.to(pouring ? 1 : 0, pouring ? Design.Theme.t.fluidDroplet : null)
    onTornChanged: if (torn) {
        // torn off again before it was a drop again, it doesn't jump there.
        if (morph.position === 0) home.snap(dropX)
        else home.to(dropX)
    }
    function tear(): void {
        if (!dismissed) torn = Logic.dropTorn(torn, isOpen, motion.pull !== null && motion.pull.thrown === null, motion.position)
    }
    // all come to rest exactly there, so the panel takes over as it is.
    function landed(): void {
        if (poured && torn && motion.settled && morph.settled && home.settled && motion.position === 1 && morph.position === 1) whole = true
        if (!poured && motion.position === 1) {
            warm = true
            Logic.foldCatalog(catalog)
        }
    }
    Primitives.Slide {
        id: motion
        // isOpen: root.onIsOpenChanged.
        // black needs no backdrop: the drop shows at once, unless a frozen
        // capture would have it in.
        revealed: root.revealed || root.poured && mapped && snapshot.live && snapshot.probed
        travel: Logic.dropTravel
        tuning: root.dismissed ? Logic.dropExit : root.trigger && root.isOpen ? Design.Theme.t.fluidRelease : Design.Theme.t.fluidSurface
        underFinger: true
        openFrom: Logic.dropOpenFrom(root.torn)
        onOpening: root.trigger = root.asked
        onPullChanged: {
            root.slack = pull !== null && pull.thrown === null ? 0 : root.slack || root.slackAt(position)
            if (pull !== null) {
                // the last panel is over: this one starts from the edge.
                if (root.dismissed) forceUnmap()
                const quarter = Frames.edgeQuarter(root.screen.width)
                const finger = pull.y + pull.dy, within = Math.min(Math.max(finger, quarter), root.screen.width - quarter)
                const x = within + Frames.stretchOf(finger - within, stack.width)
                if (!mapped) anchor.snap(x)
                else {
                    if (!root.pulled) {
                        aside.snap(root.dropX + aside.position - x)
                        aside.to(0)
                    }
                    anchor.to(x)
                }
                root.dropX = x
            }
            root.pulled = pull !== null
            // may be asked for, and let go, before it is its turn to map.
            if (!mapped) root.dropped = pull !== null
            root.tear()
        }
        onPositionChanged: root.tear()
        onRested: root.landed()
        // closed, a press from before is no tap outside a later one.
        onUsableChanged: if (!usable) fingers.untap()
        onUnmapped: {
            // a pull that waits for its turn, another one having the screen.
            root.dismissed = false
            root.whole = false
            root.dropped = pull !== null
            root.tear()
            morph.snap(0)
            aside.snap(0)
            seen.snap(0)
            reflow.snap(0)
            anchor.snap(root.dropX)
            root.unmapped()
        }
    }
    // an exit that never comes to rest: once another surface maps over it, no
    // settle waits for it, so the shell's watchdog doesn't see it.
    Timer {
        interval: Frames.settleWatchdog
        running: motion.mapped && !motion.isOpen
        onTriggered: motion.forceUnmap()
    }
    // 0 the drop, 1 the panel.
    Primitives.Fluid { id: morph; onRested: root.landed() }
    // the neck's foot on the bezel, trailing the finger.
    Primitives.Fluid { id: anchor }
    // where it tore off, which is where the panel stays.
    Primitives.Fluid { id: home; onRested: root.landed() }
    // asked for again mid-exit its rows start over at once, its height from what
    // it was: 1 `leftHeight`, 0 its own.
    property real leftHeight: 0
    Primitives.Fluid { id: reflow }
    readonly property real tall: stack.height + (leftHeight - stack.height) * reflow.progress
    // a new finger caught a drop going back in: how far beside it that was.
    property bool pulled: false
    Primitives.Fluid { id: aside; tuning: Design.Theme.t.fluidTrack }
    // the finger's depth; dismissed on its way out of the drop, what it was then.
    property real leftAt: 1
    readonly property real depth: poured && dismissed ? leftAt : motion.position
    // how far the panel hangs from its place, px. past where it tore off it stretches
    // after the finger (docs/MOTION-MATERIAL.md). only this is stretched: the slide, and
    // so what a release does, knows nothing of it.
    readonly property real hangs: depth <= 1 ? Logic.dropFloat(depth) : slack ? Logic.dropFloat(depth) * slack : stretched(depth)
    function stretched(at: real): real {
        // as long as it may get: its rows can change under the finger.
        return Frames.stretchOf(Math.min((Frames.edgeReach(at) - 1) * Logic.dropTravel, screen.height), stack.maxHeight)
    }
    // 0 under a finger. let go, it goes home by dropFloat, from where the stretch was:
    // a throw may take it further than any finger does, where `stretched` runs wild.
    property real slack: 1
    function slackAt(at: real): real { return at > 1 ? stretched(at) / Logic.dropFloat(at) : 1 }
    // how much of its place it is out of, and what is left to see of it there.
    readonly property real out: poured ? dismissed ? 1 - motion.position / leftAt : 0 : 1 - motion.position
    readonly property real grown: Math.min(Math.max(1 - out, 0), 1)
    // out of the icon it is there early, and its ink once it has room.
    readonly property real shownInPlace: trigger ? Math.min(grown * 4, 1) : grown
    readonly property real inkInPlace: trigger ? Logic.dropInk(grown) : grown
    // the panel's outline now, in `stack`.
    readonly property var drop: Logic.dropBlob(depth * Logic.dropTravel)
    // a drop is round, the panel's corners are its own.
    readonly property var corners: {
        const m = poured ? Math.min(Math.max(morph.position, 0), 1) : 1
        if (m === 1) return panel.metrics
        const r = drop.r + (panel.metrics.topLeft - drop.r) * m
        return { topLeft: r, topRight: r, bottomRight: r, bottomLeft: r }
    }
    readonly property var card: {
        const inset = trigger ? 0 : out * 14
        let place = { x: inset, y: inset, width: stack.width - inset * 2, height: tall - inset * 2 }
        if (trigger) place = Goo.gooFrame({ x: trigger.x - stack.x, y: trigger.y - stack.y, width: trigger.width, height: trigger.height }, place, trigger.height / 2, panel.metrics.topLeft, 1 - out).card
        if (!poured) return place
        const r = drop.r
        return Goo.gooFrame({ x: dropX + aside.position - r - stack.x, y: drop.y - r - stack.y, width: r * 2, height: r * 2 }, place, r, panel.metrics.topLeft, morph.position).card
    }
    // while it hangs, and what is left of its neck once it is torn: the same body
    // of glass as the panel, on the output.
    readonly property var hang: {
        if (!poured) return null
        const cap = Math.min(drop.r, card.height / 2)
        const shape = Logic.dropShape(depth * Logic.dropTravel, morph.position, anchor.position, stack.x + card.x + card.width / 2, stack.y + card.y + cap, cap)
        // the panel has the drop from the first of it: this one goes with the neck.
        return shape.tear < 1 ? Object.assign({}, shape, { r: shape.r * (1 - shape.tear) }) : null
    }
    // black until there is something to see through (a live capture, or niri), then clear from the
    // bottom up. a frozen one stays black until it is the panel.
    readonly property bool sees: poured && (drawnByNiri ? mapped : snapshot.live && snapshot.texture !== null)
    onSeesChanged: if (sees) seen.to(1)
    Primitives.Fluid { id: seen }
    // the rows are there to see, about where they will stay: before that they,
    // and the way back, take no tap. the keys don't wait for it.
    readonly property bool arrived: grown > (trigger ? 0.9 : 0.5) && (!poured || morph.position > 0.9)
    readonly property bool tappable: motion.usable && arrived
    // the keys are its own from the moment it is asked for, but not under a
    // finger that may still put it back.
    readonly property bool typing: isOpen && (motion.pull === null || motion.pull.thrown !== null)
    // lisgd's edge is deeper than the strip: this watches the rest of it, but
    // for the corners, which are others'.
    Primitives.EdgePull {
        id: watch
        zone: "top"
        by: "launcher"
        top: true
        reach: Frames.lisgdEdge / snapshot.pixelRatio
        from: reach
        to: root.width - reach
        showing: motion.mapped
        opened: true
        onEnded: root.ended()
    }

    // DesktopEntries as plain objects for results.ts. quickshell rescans on
    // changes even in a parent of an app dir (/nix/store, ~). copying costs
    // 50-70 ms on lgo-z2e: preview the cache while the finger can put it back.
    // taking the keys commits the open, even on a throw before the capture.
    property var apps: []
    // what search reads. the same one while nothing in the list changed. the open
    // doesn't wait for the rest of it: landed(), or a key before that, folds it.
    readonly property var catalog: Logic.prepare(apps, Logic.commands)
    property bool appsStale: false
    property int appsRevision: 0
    property bool appsPrimed: false
    readonly property bool canPrimeApps: !appsPrimed && !isOpen && motion.pull === null
    onTypingChanged: if (typing && appsStale) rebuildApps()
    property string query: ""
    // the steps entered so far, root first. each is { scope, title }.
    property var trail: [{ scope: { kind: "root" }, title: "" }]
    readonly property var current: trail[trail.length - 1]
    property int currentIndex: 0
    // the rows on screen. `rows` is recomputed on every input change; settle()
    // decides whether that replaces these and whether the list scrolls
    // (selection.ts).
    property var shown: []
    // the query and step `shown` was computed for: a rows change under the
    // same ones is a passive refresh.
    property var settledFor: ({ query: "", scope: "" })
    // a refresh that arrived mid-flick, applied when the movement ends.
    property bool refreshPending: false

    // dynamic choices for "choose" commands, keyed by provider name. only the
    // current step's providers are read, so pipewire churn elsewhere doesn't
    // recompute the rows. closed, none are. without any it is always the same
    // object, or opening and closing would each compute the same rows again.
    readonly property var noProviders: ({})
    readonly property var providers: {
        const names = isOpen ? Logic.providersFor(current.scope, Logic.commands) : []
        if (names.length === 0) return noProviders
        const out = {}
        for (const name of names) {
            // a vertical's own live options (../verticals/vertical.ts `choices`).
            if (name.indexOf("vertical:") === 0 && registry !== null) out[name] = registry.choices(name.slice(9))
        }
        return out
    }
    // the vertical whose choices this step lists, held (Registry.hold) while it does.
    readonly property string choosing: isOpen ? Logic.providersFor(current.scope, Logic.commands).filter(name => name.indexOf("vertical:") === 0).join() : ""
    property var held: null // { id, key }: the screen can be gone by the release
    onChoosingChanged: holdChoices(choosing)
    Component.onDestruction: holdChoices("")
    function holdChoices(next) {
        if (registry === null) return
        if (held !== null) registry.hold(held.id, held.key, false)
        held = next === "" ? null : { id: next.slice(9), key: "card:launcher-" + (screen ? screen.name : "") }
        if (held !== null) registry.hold(held.id, held.key, true)
    }
    readonly property var rows: Logic.search(catalog, { query: query, scope: current.scope, providers: providers })

    // DesktopEntries can finish its first scan after Component.onCompleted.
    // coalesce that burst, but never start a copy under a new finger.
    function primeApps(): void {
        if (canPrimeApps && DesktopEntries.applications.values.length > 0) rebuildApps()
    }

    function rebuildApps(): void {
        const revision = appsRevision
        const entries = DesktopEntries.applications.values
        const next = []
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i]
            if (!e || e.noDisplay || !e.name) continue
            next.push({ id: e.id, name: e.name, genericName: e.genericName, keywords: e.keywords, icon: e.icon })
        }
        // a valuesChanged during the copy supersedes this snapshot.
        if (revision !== appsRevision) return
        if (entries.length > 0) appsPrimed = true
        appsStale = false
        apps = next
    }

    // brings `shown`, the selection and the scroll in line with `rows`.
    // change: a selection.ts Change, or "" to tell step/query/refresh apart.
    function settle(change, delta): void {
        const now = { query: query, scope: JSON.stringify(trail.map(function(step) { return step.scope })) }
        if (change === "")
            change = now.scope !== settledFor.scope ? "step" : now.query !== settledFor.query ? "query" : "refresh"
        const plan = Logic.settle({
            change: change,
            shown: shown,
            next: rows,
            index: currentIndex,
            delta: delta === undefined ? 0 : delta,
            selectionInView: list.selectionInView(),
            moving: list.moving || list.dragging
        })
        if (plan.defer) {
            refreshPending = true
            return
        }
        refreshPending = false
        settledFor = now
        const keptY = list.contentY
        if (plan.replace) {
            shown = rows
            // a new model resets ListView's currentIndex (and drops its binding)
            // and its position; give both back before deciding the scroll.
            list.currentIndex = Qt.binding(function() { return root.currentIndex })
        }
        currentIndex = plan.index
        // a replaced model resets the viewport; put it back first, so a reveal
        // only moves as far as the selection needs (none if it's already sharp).
        if (plan.replace) list.restoreY(keptY)
        if (plan.scroll === "reveal") list.revealCurrent()
    }

    function navigate(delta): void {
        if (shown.length === 0) return
        settle("navigate", delta)
    }

    function reset(): void {
        // already at the root, a new trail would only compute the rows again.
        if (trail.length > 1) trail = trail.slice(0, 1)
        query = ""
        currentIndex = 0
    }

    // one event per showing (../primitives/events.ts): what was typed last, how
    // much, and what it led to.
    property var session: null
    property int typedCount: 0
    property int stepCount: 0
    property real slowest: 0
    property string lastTyped: ""
    function typed(text: string): void {
        const from = Date.now()
        if (text.length > query.length) typedCount += text.length - query.length
        // computes the rows and settles them, all in here.
        query = text
        lastTyped = text
        slowest = Math.max(slowest, Date.now() - from)
    }
    // taken before what ends it, which closes the panel; told after.
    function takeSession(): var {
        const run = session
        session = null
        return { run: run, values: { query: lastTyped, typedCount: typedCount, stepCount: stepCount, itemCount: shown.length, slowestMs: slowest } }
    }
    function endSession(taken: var, outcome: string, values: var): void {
        taken.run?.finish(outcome, Object.assign(taken.values, values))
    }

    function activate(row): void {
        // nothing runs from a panel the user can't see yet, or any more.
        if (!drawn || !motion.usable) return
        const action = row.action
        if (action.kind === "enter") {
            trail = trail.concat([{ scope: action.scope, title: action.title }])
            query = ""
            stepCount++
            return
        }
        if (action.kind === "launch") {
            const entry = DesktopEntries.byId(action.appId)
            if (!entry) {
                const taken = takeSession()
                runner.say(row.title, "can't find it · it may have been removed")
                // notices wait while the launcher is open.
                closeRequested()
                endSession(taken, "failed", { action: "launch", appId: action.appId, reasonCode: "app_missing" })
                return
            }
            // in its own transient scope, not quickshell.service's cgroup: a
            // shell restart (rebuild, crash, `systemctl --user restart`) would
            // otherwise take Steam and its game down with it.
            const command = ["systemd-run", "--user", "--scope", "--collect", "--quiet", "--"]
            // the terminal of ../../niri/home.nix's Mod+Return.
            if (entry.runInTerminal) command.push("ghostty", "-e")
            for (let i = 0; i < entry.command.length; i++) command.push(entry.command[i])
            const taken = takeSession()
            Quickshell.execDetached({ command: command, workingDirectory: entry.workingDirectory })
            closeRequested()
            // detached: whether it came up, nobody says.
            endSession(taken, "unknown", { action: "launch", appId: action.appId, reasonCode: "dispatched" })
            return
        }
        if (action.kind === "exec") {
            const taken = takeSession()
            // a row's own title can be a question, or just "on".
            runner.run(action.commandId, Logic.commands.find(c => c.id === action.commandId)?.title ?? row.title, action.steps)
            closeRequested()
            // how it went is in its `launcher.command` (Runner.qml).
            endSession(taken, "unknown", { action: action.commandId, reasonCode: "dispatched" })
        }
    }

    function back(): void {
        if (trail.length > 1) {
            trail = trail.slice(0, trail.length - 1)
            query = ""
        } else {
            closeRequested()
        }
    }

    // keep the sink list live while the output-device step is open. sinks only:
    // an input held here could not be read anew (verticals/MicProvider.qml).
    PwObjectTracker {
        objects: Pipewire.nodes.values.filter(n => n && n.isSink && !n.isStream)
    }

    onIsOpenChanged: {
        const openedAt = Date.now()
        if (isOpen) {
            typedCount = 0
            stepCount = 0
            slowest = 0
            lastTyped = requestedQuery
            renew()
            dismissed = false
            if (motion.mapped) {
                leftHeight = tall
                reflow.snap(1)
                reflow.to(0)
            }
        } else if (motion.mapped && motion.revealed && (!poured || torn && motion.position > 0)) {
            leftAt = motion.position
            dismissed = true
        }
        motion.isOpen = isOpen
        tear()
        if (isOpen) {
            // a prefilled search must select the best match in the fresh rows,
            // not keep the old match by key when typing changes afterwards.
            if (appsStale && motion.pull === null) rebuildApps()
            reset()
            query = requestedQuery
            search.forceActiveFocus()
            // the same query keeps the same rows, so no onRowsChanged:
            // undo a flick left over from the last open.
            settle("reopen")
        }
        if (isOpen) session = Frames.beginEvent("launcher.search", "interactive", {}, Date.now() - openedAt)
        else endSession(takeSession(), "skipped", { reasonCode: "dismissed" })
    }
    onRequestedQueryChanged: {
        if (isOpen && requestedQuery.length > 0) {
            reset()
            query = requestedQuery
            lastTyped = requestedQuery
            settle("query")
        }
    }
    // on its way out it keeps the rows it had: closed, a step has no choices.
    onRowsChanged: if (isOpen || !motion.mapped) settle("")

    Component.onCompleted: {
        rebuildApps()
        settle("")
    }
    Connections {
        target: DesktopEntries.applications
        function onValuesChanged(): void {
            root.appsRevision++
            if (root.typing) root.rebuildApps()
            else {
                root.appsStale = true
                if (root.canPrimeApps) Qt.callLater(root.primeApps)
            }
        }
    }

    anchors {
        top: true
        bottom: true
        left: true
        right: true
    }
    visible: motion.mapped
    color: "transparent"
    exclusiveZone: 0

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-launcher"
    // keyboard only while open, so typing goes to the search field.
    WlrLayershell.keyboardFocus: !typing ? WlrKeyboardFocus.None
        : keyboardYield ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive

    // no taps until the glass shows: an invisible panel mustn't eat them.
    mask: Primitives.Cover {
        item: motion.usable ? everything : nothing
        holes: root.holes
        origin: snapshot.outputOrigin
    }

    Item {
        id: everything
        anchors.fill: parent
    }

    Item {
        id: nothing
        width: 0
        height: 0
    }

    // the window sits below any reserved strip (top edge only; the bar
    // reserves none), so its origin on the output is whatever height it lost.
    Primitives.GlassBackdrop {
        id: snapshot
        screen: root.screen
        mapped: root.visible && !root.drawnByNiri
        // the neck can follow a finger anywhere. once it lands this is
        // one rounded box, even as the result list changes height.
        copyBounds: !root.poured && motion.settled && motion.position === 1
            && root.card.width >= 34 && root.card.height >= 34
            ? Frames.inflate({ x: stack.x + root.card.x, y: outputOrigin.y + stack.y + root.card.y,
                width: root.card.width, height: root.card.height }, 80) : null
        outputOrigin: Qt.point(0, root.screen.height - root.height)
    }

    Item {
        id: stack
        // macos spotlight scale: compact, and only as tall as its rows. the top
        // edge stays put while the list grows or shrinks, so typing doesn't
        // make the search field jump.
        readonly property var place: root.trigger ? Logic.iconPlace(root.trigger.x, Design.Theme.t.barHeight, root.screen.width, root.screen.height, width, Design.Theme.t.space2)
            : root.dropped ? Logic.dropPlace(home.position, root.screen.width, root.screen.height, width, Design.Theme.t.space8) : null
        readonly property int maxHeight: place ? place.maxHeight : Math.min(root.screen.height - Design.Theme.t.space8 * 2, 480)
        readonly property int chromeHeight: panel.inset * 2 + header.height + column.spacing
        readonly property int emptyHeight: 44

        x: place ? place.x : (parent.width - width) / 2
        y: (place ? place.y : Math.round((root.screen.height - maxHeight) / 2)) + (root.poured ? root.hangs : 0)
        width: Math.min(root.screen.width - Design.Theme.t.space8 * 2, 460)
        height: Math.min(maxHeight, chromeHeight + Math.max(emptyHeight, list.contentHeight))
        // hidden, not invisible, while the snapshot is taken: the search field
        // keeps focus and takes keys.
        opacity: motion.revealed ? 1 : 0

        Primitives.LiquidGlass {
            id: glass
            byNiri: true
            readonly property var rest: Design.Theme.t.liquidGlass
            // out of the edge it is one body with the bezel: from the output's top,
            // and as wide as the feet, 109px to either side of the root, or of the drop
            // that has run ahead of it.
            readonly property rect box: {
                const c = root.card
                if (!root.poured) return Qt.rect(c.x, c.y, c.width, c.height)
                const h = root.hang
                const left = h ? Math.min(c.x, Math.min(h.root, h.x) - 112 - stack.x) : c.x
                const right = h ? Math.max(c.x + c.width, Math.max(h.root, h.x) + 112 - stack.x) : c.x + c.width
                const bottom = h ? Math.max(c.y + c.height, h.y + h.r + 8 - stack.y) : c.y + c.height
                return Qt.rect(left, -stack.y, right - left, Math.max(1, bottom + stack.y))
            }
            // black at its top, however it was opened, down to the drop's end or
            // the card's; out of the icon all black as it leaves the bar.
            readonly property var fade: root.poured ? Logic.dropFade(root.depth * Logic.dropTravel, morph.position, seen.position, stack.y + root.card.y, root.card.height)
                : { from: stack.y + root.card.y, length: root.card.height, end: Logic.dropVeil(root.trigger ? root.grown : 1) }
            // it fades whole: glass that thins would light up under its black.
            opacity: root.shownInPlace
            x: box.x - spec.spill
            y: box.y - spec.spill
            width: box.width + spec.spill * 2
            height: box.height + spec.spill * 2
            // keep the drop legible over black, then ease into the panel's own rim.
            spec: root.poured ? Object.assign({}, rest, {
                shadow: rest.shadow * Logic.dropShadow(morph.position),
                rimQuiet: 0.35 + (rest.rimQuiet - 0.35) * morph.progress,
                rimDamp: 0.35 + (rest.rimDamp - 0.35) * morph.progress
            }) : rest
            // one frame, taken with the glass on screen, has that in it.
            backdrop: root.seenByNiri && !snapshot.live ? null : snapshot.texture
            tint: ({ attached: { top: fade.length }, overscan: fade.from - stack.y - box.y, startVeil: 1, endVeil: fade.end })
            shapes: [{ x: root.card.x - box.x, y: root.card.y - box.y, width: root.card.width, height: root.card.height, metrics: root.corners }]
            pour: root.hang ? { drop: root.hang, x: -stack.x - box.x, y: 0 } : null
        }

        // the panel's content, hung from the top of the outline and cut to it.
        Item {
            id: ink
            x: root.card.x
            y: root.card.y
            width: root.card.width
            height: root.card.height
            clip: root.poured || motion.position !== 1 || reflow.active
            opacity: root.inkInPlace * (root.poured ? Math.max(Logic.dropInk(morph.position), root.warm ? 0 : 0.004) : 1)
        }

        Primitives.Frame {
            id: panel
            parent: ink
            x: (ink.width - width) / 2
            width: stack.width
            height: stack.height
            // it grows with the outline, or the rows would be cut at both sides.
            transformOrigin: Item.Top
            scale: ink.width / width
            // cuts nothing. a clip always has a matrix of its own, so text on
            // half a pixel rounds the same however much there is in the rows
            // (ResultList.qml place()).
            clip: true
            role: "panel"
            material: "glass"
            // the LiquidGlass above paints it.
            grouped: true
            // content on the launcher's tall face: glassInk pushed to pure
            // white, with muted text closer to it, so subtitles and the
            // placeholder read over busy windows. always light.
            readonly property var content: Design.Theme.t.launcherInk
            // header controls: lighter, more opaque fills over the clearing
            // glass (refs/6's selected capsule), a white hairline, and a
            // brighter ring when focused. flat, so no glass on glass.
            readonly property var lens: ({
                fill: Qt.rgba(1, 1, 1, 0.12),
                hover: Qt.rgba(1, 1, 1, 0.16),
                pressed: Qt.rgba(1, 1, 1, 0.22),
                line: Qt.rgba(1, 1, 1, 0.16),
                ring: Qt.rgba(1, 1, 1, 0.55)
            })

            Item {
                anchors.fill: parent

                // results fill the whole content area and scroll up behind the
                // stationary search row (docs/MATERIAL.md, "scroll past the
                // fold"): the first row rests below it, inset by header + gap,
                // and rows under it blur and fade through `edge`.
                Item {
                    id: column
                    readonly property int spacing: Design.Theme.t.space2
                    anchors.fill: parent

                    // the header's padding and gaps are not holes: taps and
                    // hover there must not reach the rows scrolled behind it.
                    // under the controls (same z, declared first), over the list.
                    MouseArea {
                        z: 2
                        width: header.width
                        height: header.height
                        hoverEnabled: true
                        onClicked: search.forceActiveFocus()
                    }

                    Row {
                        id: header
                        // above the rows and their edge effect: always sharp.
                        z: 2
                        width: parent.width
                        height: 44
                        spacing: Design.Theme.t.space2

                        // back is a tap target for touch; escape/backspace do the same.
                        Primitives.Frame {
                            id: backButton
                            visible: root.trail.length > 1
                            width: visible ? 44 : 0
                            height: 44
                            role: "field"
                            outer: panel.metrics
                            material: "highlight"
                            border: 1
                            fill: backTap.pressed ? panel.lens.pressed : backTap.containsMouse ? panel.lens.hover : panel.lens.fill
                            stroke: panel.lens.line

                            Symbols.Symbol {
                                anchors.fill: parent
                                name: "chevron.left"
                                pointSize: 13
                                color: panel.content.fg
                            }

                            // the frame insets its child by its border; take
                            // the full 44x44 back.
                            MouseArea {
                                id: backTap
                                enabled: root.tappable
                                anchors.fill: parent
                                anchors.margins: -backButton.border
                                hoverEnabled: true
                                onClicked: root.back()
                            }
                        }

                        Primitives.Frame {
                            id: searchBox
                            width: parent.width - backButton.width - (backButton.visible ? parent.spacing : 0)
                            height: 44
                            role: "field"
                            outer: panel.metrics
                            material: "highlight"
                            border: 1
                            fill: panel.lens.fill
                            stroke: search.activeFocus ? panel.lens.ring : panel.lens.line

                            Item {
                                anchors.fill: parent

                                TextInput {
                                    id: search
                                    anchors.fill: parent
                                    anchors.leftMargin: Design.Theme.t.space3 - searchBox.border
                                    anchors.rightMargin: Design.Theme.t.space3 - searchBox.border
                                    verticalAlignment: TextInput.AlignVCenter
                                    color: panel.content.fg
                                    selectionColor: panel.content.fill
                                    font.family: Design.Theme.t.fontSans
                                    renderType: TextInput.NativeRendering
                                    font.pixelSize: Design.Theme.t.bodyMd
                                    clip: true
                                    text: root.query
                                    onTextEdited: root.typed(text)

                                    // Qt's own cursor blinks forever: a full
                                    // window repaint (glass and all) every
                                    // half flash, 2 fps with the launcher
                                    // idle. this one blinks a few seconds
                                    // after open or an edit, then holds lit.
                                    cursorDelegate: Rectangle {
                                        id: caret
                                        property bool lit: true
                                        width: 1
                                        color: panel.content.fg
                                        visible: search.cursorVisible && lit

                                        // the system turned blinking off
                                        // (Qt: flash time under 2ms): no timers.
                                        readonly property bool blinks: Qt.styleHints.cursorFlashTime >= 2
                                        function wake(): void {
                                            lit = true
                                            if (!blinks) return
                                            blinkWindow.restart()
                                            blink.restart()
                                        }

                                        Connections {
                                            target: search
                                            function onCursorVisibleChanged(): void { caret.wake() }
                                            function onCursorPositionChanged(): void { caret.wake() }
                                            function onTextChanged(): void { caret.wake() }
                                        }
                                        Timer {
                                            id: blinkWindow
                                            interval: 5000
                                            onTriggered: caret.lit = true
                                        }
                                        Timer {
                                            id: blink
                                            interval: Math.max(250, Qt.styleHints.cursorFlashTime / 2)
                                            repeat: true
                                            running: caret.blinks && blinkWindow.running && search.cursorVisible
                                            onTriggered: caret.lit = !caret.lit
                                        }
                                        Component.onCompleted: wake()
                                    }

                                    function activateCurrent(): void {
                                        if (root.shown.length > 0) root.activate(root.shown[Math.min(root.currentIndex, root.shown.length - 1)])
                                    }

                                    Keys.onEscapePressed: root.back()
                                    Keys.onUpPressed: root.navigate(-1)
                                    Keys.onDownPressed: root.navigate(1)
                                    // held down, it would answer the question it just opened.
                                    Keys.onReturnPressed: event => { if (!event.isAutoRepeat) activateCurrent() }
                                    Keys.onEnterPressed: event => { if (!event.isAutoRepeat) activateCurrent() }
                                    Keys.onPressed: function(event) {
                                        if (event.key === Qt.Key_Backspace && root.query.length === 0 && root.trail.length > 1) {
                                            root.back()
                                            event.accepted = true
                                        }
                                    }
                                }

                                Primitives.T {
                                    anchors.left: parent.left
                                    anchors.leftMargin: search.anchors.leftMargin
                                    anchors.verticalCenter: parent.verticalCenter
                                    visible: root.query.length === 0
                                    ink: panel.content
                                    tone: "muted"
                                    text: root.trail.length > 1 ? root.current.title : "search apps and actions"
                                }
                            }
                        }
                    }

                    // the glass is drawn once behind this viewport;
                    // rows only paint their highlight.
                    ResultList {
                        id: list
                        enabled: root.tappable
                        anchors.fill: parent
                        topMargin: header.height + column.spacing
                        rows: root.shown
                        currentIndex: root.currentIndex
                        outer: panel.metrics
                        ink: panel.content
                        onActivated: function(row) { root.activate(row) }
                        // root.settle() says when to scroll (selection.ts); these
                        // only measure and move.
                        function rowTop(i: int): real {
                            return originY + Math.min(i, count - 1) * (rowHeight + spacing)
                        }
                        // wholly in the sharp area: revealing it wouldn't move.
                        function selectionInView(): bool {
                            if (count === 0) return false
                            return Math.abs(edge.reveal(rowTop(root.currentIndex), rowHeight) - contentY) < 0.5
                        }
                        // not positionViewAtBeginning(): it puts row zero at
                        // contentY 0, ignoring topMargin, so behind the field.
                        function revealCurrent(): void {
                            if (count === 0) return
                            cancelFlick()
                            forceLayout()
                            contentY = edge.reveal(rowTop(root.currentIndex), rowHeight)
                        }
                        // a replaced model resets the position: put it back,
                        // clamped to the new extent.
                        function restoreY(y: real): void {
                            forceLayout()
                            const start = originY - topMargin
                            const end = Math.max(start, originY + contentHeight + bottomMargin - height)
                            contentY = Math.min(end, Math.max(start, y))
                        }
                        onMovementEnded: if (root.refreshPending) root.settle("refresh")
                    }

                    // one effect for the list: header depth + 12 under the
                    // search row, a short bare-edge cue at the bottom. clipped
                    // to the card (in this item's px), its corners too.
                    Primitives.ScrollEdge {
                        id: edge
                        z: 1
                        target: list
                        bandTop: header.height + 12
                        bandBottom: 32
                        clipShape: ({ x: -panel.inset, y: -panel.inset, width: stack.width, height: stack.height, metrics: panel.metrics })
                    }
                }

                Primitives.T {
                    anchors.horizontalCenter: parent.horizontalCenter
                    anchors.bottom: parent.bottom
                    anchors.bottomMargin: (stack.emptyHeight - height) / 2
                    visible: root.shown.length === 0
                    ink: panel.content
                    tone: "muted"
                    text: "no matches"
                }
            }
        }
    }

    function retire(): void { fingers.retire() }

    // tapping outside the panel closes it; a swipe doesn't. outside is where the
    // finger came down: what it tapped may have changed the panel by its lift.
    Primitives.Fingers {
        id: fingers
        property bool outside: false
        anchors.fill: parent
        showing: motion.mapped
        onReset: watch.reset()
        onLanded: (x, y) => {
            const c = root.card, u = x - stack.x - c.x, v = y - stack.y - c.y
            outside = u < 0 || v < 0 || u >= c.width || v >= c.height
            watch.landed(x, y)
        }
        onMoved: (x, y) => watch.moved(x, y)
        onLifted: (released) => watch.lifted(released)
        onTapped: if (outside && motion.usable) root.closeRequested()
    }
}
