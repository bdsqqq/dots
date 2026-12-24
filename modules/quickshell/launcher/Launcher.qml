// Launcher.qml
// touch-first launcher: apps plus system actions, searched with match-sorter
// ranking, some actions taking a second step (pick a value, confirm).
// why: vicinae's list can't be scrolled by touch on the handheld. this reuses
//      the shell's own frames and tokens so it looks like the rest of it.
//
// liquid glass over a snapshot of the output, taken as the window maps
// (../primitives/GlassBackdrop.qml): two lobes, header and results, drawn as
// one body that pinches where they meet. it floats, touching no screen edge,
// so it has no black to bleed in (../docs/MATERIAL.md, "bezel bleed"): both
// lobes are the shared `clear` tint (../docs/refs/3-home-clear.jpg). only on
// its way out of the top edge is it black: a droplet under the finger, black at
// the bezel and glass at its end, which tears off and clears into the panel
// (droplet.ts), one body and one pass all along. opened any other way it
// grows in place, and so it leaves; a pull that catches it leaving draws it
// into the drop from what is left of it. the field
// and back button are flat light fills on it, never a second glass: apple
// avoids glass on glass (wwdc25 219). until the snapshot lands the panel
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
// @signal unmapped - the window left the screen (the shell's settle waits for it)
// @prop asked - the bar's icon that asked for it, as a rect on the output, or
//   null: any other way
// @prop trigger - read-only: `asked` as it mapped. it grows out of that, hangs
//   below it, and goes back into it, also when asked for again on its way out
// @prop requestedQuery - prefilled search text (ipc `launcher search`)
// @prop holes - what others take on this output (../primitives/Cover.qml)
// @prop keyboardYield - the display revert prompt has the keyboard (../shell.qml)
// @prop registry - verticals/Registry.qml, for the choices verticals supply
// @signal closeRequested - escape at the root, backdrop tap, or after an action ran

import QtQuick
import Quickshell
import Quickshell.Io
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

    signal closeRequested
    signal unmapped
    signal ended

    readonly property alias slide: motion
    readonly property alias mapped: motion.mapped
    readonly property alias following: watch.following
    function forceUnmap(): void { motion.forceUnmap() }

    // out of the edge, until it has settled as the panel or gone back.
    property bool poured: false
    // it came out as a drop: siri's line of light stays along its bottom until it
    // is gone. one opened by key or icon keeps the plain rim.
    property bool lit: false
    onPouredChanged: if (!motion.mapped) lit = poured
    property bool torn: false
    // the rows cost a first drawing (with the glass ~100ms on lgo-z2e): the first
    // drop has it while it hangs, unseen, not as it tears off.
    property bool warm: false
    // where the finger has the drop.
    property real dropX: 0
    readonly property bool pouring: poured && torn && snapshot.revealed
    onPouringChanged: if (poured) morph.to(pouring ? 1 : 0, pouring ? Design.Theme.t.fluidDroplet : null)
    function tear(): void {
        torn = Logic.dropTorn(torn, isOpen, motion.pull !== null && motion.pull.thrown === null, motion.position)
    }
    // all come to rest exactly there, so the panel takes over as it is.
    function landed(): void {
        if (poured && torn && motion.settled && morph.settled && carry.settled && motion.position === 1 && morph.position === 1) poured = false
        if (!poured && motion.position === 1) warm = true
    }
    Primitives.Slide {
        id: motion
        // isOpen: root.onIsOpenChanged.
        // black needs no backdrop: the drop shows at once, unless a frozen
        // capture would have it in.
        revealed: snapshot.revealed || root.poured && mapped && snapshot.live && snapshot.probed
        travel: Logic.dropTravel
        tuning: root.trigger && root.isOpen ? Design.Theme.t.fluidRelease : Design.Theme.t.fluidSurface
        underFinger: true
        openFrom: Logic.dropOpenFrom(root.torn)
        onOpening: root.trigger = root.asked
        onPullChanged: {
            if (pull !== null) {
                const quarter = Frames.edgeQuarter(root.screen.width)
                const x = Frames.resist(pull.y + pull.dy, quarter, root.screen.width - quarter, 60)
                // one leaving in place goes on until this pull is granted
                // (catchLeaving); gone by then, the drop starts from the edge.
                if (!mapped || !root.poured) anchor.snap(x)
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
            if (!mapped) root.poured = pull !== null
            root.tear()
        }
        onPositionChanged: root.tear()
        onRested: root.landed()
        // closed, a press from before is no tap outside a later one.
        onUsableChanged: if (!usable) fingers.untap()
        onUnmapped: {
            // a pull that waits for its turn, another one having the screen.
            root.poured = pull !== null
            root.lit = root.poured
            morph.snap(0)
            carry.snap(0)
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
    // a pull caught it leaving in place, `caught` of the way out: 1 as it was
    // then, 0 none of that is left.
    property real caught: 0
    Primitives.Fluid { id: carry; onRested: root.landed() }
    function catchLeaving(): void {
        caught = 1 - motion.position
        carry.snap(1)
        carry.to(0, null, caught > 0 ? -motion.velocity / caught : 0)
        // what there was to see through it stays.
        if (snapshot.live && snapshot.texture) seen.snap(1)
        morph.snap(1)
        morph.to(0)
        poured = true
    }
    // asked for again mid-exit its rows start over at once, its height from what
    // it was: 1 `leftHeight`, 0 its own.
    property real leftHeight: 0
    Primitives.Fluid { id: reflow }
    readonly property real tall: stack.height + (leftHeight - stack.height) * reflow.progress
    // a new finger caught a drop going back in: how far beside it that was.
    property bool pulled: false
    Primitives.Fluid { id: aside; tuning: Design.Theme.t.fluidTrack }
    // how much of its place it is out of, and what is left to see of it there.
    readonly property real out: poured ? caught * carry.position : 1 - motion.position
    readonly property real grown: Math.min(Math.max(1 - out, 0), 1)
    // out of the icon it is there early, and its ink once it has room.
    readonly property real shownInPlace: trigger ? Math.min(grown * 4, 1) : grown
    readonly property real inkInPlace: trigger ? Logic.dropInk(grown) : grown
    // the panel's outline now, in `stack`.
    readonly property var drop: Logic.dropBlob(motion.position * Logic.dropTravel)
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
        const shape = Logic.dropShape(motion.position * Logic.dropTravel, morph.position, anchor.position, stack.x + card.x + card.width / 2, stack.y + card.y + cap, cap)
        // the panel has the drop from the first of it: this one goes with the neck.
        return shape.tear < 1 ? Object.assign({}, shape, { r: shape.r * (1 - shape.tear) }) : null
    }
    // black until there is a live capture to see through, then clear from the
    // bottom up. a frozen one stays black until it is the panel.
    readonly property bool sees: poured && snapshot.live && snapshot.texture !== null
    onSeesChanged: if (sees) seen.to(1)
    Primitives.Fluid { id: seen }
    readonly property var lobes: Logic.dropLobes(card.width, card.height, stack.seam, Design.Theme.t.liquidGlass.merge, Math.min(poured ? morph.position : 1, trigger ? grown : 1))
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

    // snapshot of DesktopEntries as plain objects, rebuilt when entries change
    // while open, else on the next open.
    // why: results.ts is plain js and must not depend on qml object types.
    property var apps: []
    // entries changed while closed. quickshell rescans them on any create,
    // delete or rename in a parent of an app dir (/nix/store, ~), and a rebuild
    // costs 50-70 ms on lgo-z2e, so a closed launcher only takes note.
    property bool appsStale: false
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
    // recompute the rows. closed, none are.
    readonly property var providers: {
        if (!isOpen) return {}
        const names = Logic.providersFor(current.scope, Logic.commands)
        const out = {}
        for (const name of names) {
            if (name === "audio-sinks") out[name] = audioSinks()
            // a vertical's own live options (../verticals/vertical.ts `choices`).
            else if (name.indexOf("vertical:") === 0 && registry !== null) out[name] = registry.choices(name.slice(9))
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
    readonly property var rows: Logic.results({
        query: query,
        scope: current.scope,
        apps: apps,
        commands: Logic.commands,
        providers: providers
    })

    function audioSinks() {
        const nodes = Pipewire.nodes.values
        const sinks = []
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i]
            if (!n || !n.isSink || !n.audio || n.isStream) continue
            sinks.push({
                id: String(n.id),
                title: n.nickname || n.description || n.name || "unknown",
                current: n === Pipewire.defaultAudioSink
            })
        }
        return sinks
    }

    function rebuildApps(): void {
        const entries = DesktopEntries.applications.values
        const next = []
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i]
            if (!e || e.noDisplay || !e.name) continue
            next.push({ id: e.id, name: e.name, genericName: e.genericName, keywords: e.keywords, icon: e.icon })
        }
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
        trail = [{ scope: { kind: "root" }, title: "" }]
        query = ""
        currentIndex = 0
    }

    // one significant operation per activation, with enough context to read alone.
    function report(outcome, row, extra): void {
        console.info("launcher: " + JSON.stringify(Object.assign({
            operation: "activate",
            outcome: outcome,
            action: row.action.kind,
            target: row.action.appId || row.action.commandId || row.key,
            scope: current.scope.kind,
            depth: trail.length - 1,
            queryLength: query.length
        }, extra || {})))
    }

    function activate(row): void {
        // nothing runs from a panel the user can't see yet, or any more.
        if (!snapshot.revealed || !motion.usable) return
        const action = row.action
        if (action.kind === "enter") {
            trail = trail.concat([{ scope: action.scope, title: action.title }])
            query = ""
            report("entered", row)
            return
        }
        if (action.kind === "launch") {
            const entry = DesktopEntries.byId(action.appId)
            if (!entry) {
                report("missing", row)
                return
            }
            // in its own transient scope, not quickshell.service's cgroup: a
            // shell restart (rebuild, crash, `systemctl --user restart`) would
            // otherwise take Steam and its game down with it.
            const command = ["systemd-run", "--user", "--scope", "--collect", "--quiet", "--"]
            for (let i = 0; i < entry.command.length; i++) command.push(entry.command[i])
            Quickshell.execDetached({ command: command, workingDirectory: entry.workingDirectory })
            report("launched", row)
            closeRequested()
            return
        }
        if (action.kind === "exec") {
            runner.run(action.steps, row)
            closeRequested()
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

    // runs a command's argv steps in order; stops at the first failure.
    Process {
        id: runner

        property var pending: []
        property var row: null
        property int stepCount: 0

        function run(steps, forRow): void {
            pending = steps.slice(1)
            row = forRow
            stepCount = steps.length
            command = steps[0]
            running = true
        }

        onExited: function(code, status) {
            if (code !== 0) {
                root.report("failed", row, { exitCode: code, failedStep: stepCount - pending.length })
                pending = []
                return
            }
            if (pending.length === 0) {
                root.report("ran", row, { steps: stepCount })
                return
            }
            command = pending[0]
            pending = pending.slice(1)
            running = true
        }
    }

    // keep the sink list live while the output-device step is open. sinks only:
    // an input held here could not be read anew (verticals/MicProvider.qml).
    PwObjectTracker {
        objects: Pipewire.nodes.values.filter(n => n && n.isSink && !n.isStream)
    }

    onIsOpenChanged: {
        if (isOpen && motion.mapped) {
            leftHeight = tall
            reflow.snap(1)
            reflow.to(0)
            // before the finger has it, while its speed is still the exit's.
            if (!poured && motion.pull !== null && motion.pull.thrown === null) catchLeaving()
        }
        motion.isOpen = isOpen
        tear()
        if (isOpen) {
            if (appsStale) rebuildApps()
            reset()
            query = requestedQuery
            search.forceActiveFocus()
            // the same query keeps the same rows, so no onRowsChanged:
            // undo a flick left over from the last open.
            settle("reopen")
        }
    }
    onRequestedQueryChanged: {
        if (isOpen && requestedQuery.length > 0) {
            reset()
            query = requestedQuery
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
            if (root.isOpen) root.rebuildApps()
            else root.appsStale = true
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
        mapped: root.visible
        outputOrigin: Qt.point(0, root.screen.height - root.height)
    }

    Item {
        id: stack
        // macos spotlight scale: compact, and only as tall as its rows. the top
        // edge stays put while the list grows or shrinks, so typing doesn't
        // make the search field jump.
        readonly property var place: root.trigger ? Logic.iconPlace(root.trigger.x, Design.Theme.t.barHeight, root.screen.width, root.screen.height, width, Design.Theme.t.space2) : null
        readonly property int maxHeight: place ? place.maxHeight : Math.min(root.screen.height - Design.Theme.t.space8 * 2, 480)
        readonly property int chromeHeight: panel.inset * 2 + header.height + column.spacing
        readonly property int emptyHeight: 44
        // where the lobes meet: halfway through the gap under the header.
        readonly property real seam: panel.inset + header.height + column.spacing / 2

        x: place ? place.x : (parent.width - width) / 2
        y: (place ? place.y : Math.round((root.screen.height - maxHeight) / 2)) + (root.poured ? Logic.dropFloat(motion.position) * (1 - carry.progress) : 0)
        width: Math.min(root.screen.width - Design.Theme.t.space8 * 2, 460)
        height: Math.min(maxHeight, chromeHeight + Math.max(emptyHeight, list.contentHeight))
        // hidden, not invisible, while the snapshot is taken: the search field
        // keeps focus and takes keys.
        opacity: motion.revealed ? 1 : 0

        Primitives.LiquidGlass {
            readonly property var rest: Design.Theme.t.liquidGlass
            // out of the edge it is one body with the bezel: from the output's top,
            // and as wide as the feet, 109px to either side of the root.
            readonly property rect box: {
                const c = root.card
                if (!root.poured) return Qt.rect(c.x, c.y, c.width, c.height)
                const h = root.hang
                const left = h ? Math.min(c.x, h.root - 112 - stack.x) : c.x
                const right = h ? Math.max(c.x + c.width, h.root + 112 - stack.x) : c.x + c.width
                const bottom = h ? Math.max(c.y + c.height, h.y + h.r + 8 - stack.y) : c.y + c.height
                return Qt.rect(left, -stack.y, right - left, Math.max(1, bottom + stack.y))
            }
            // the tint's, black at the bezel, or as it leaves the bar.
            readonly property var fade: root.poured ? Logic.dropFade(motion.position * Logic.dropTravel, morph.position, seen.position, rest.clearVeil * progress) : null
            readonly property real veil: Logic.dropVeil(root.trigger ? root.grown : 1, rest.clearVeil)
            // no picture to see through yet: black, but not all at once.
            // nor out of the icon: glass that thins would light up on the bar.
            opacity: snapshot.texture && !root.trigger ? 1 : root.shownInPlace
            x: box.x - spec.spill
            y: box.y - spec.spill
            width: box.width + spec.spill * 2
            height: box.height + spec.spill * 2
            // no rim on the black. a panel caught leaving gets the light as it turns into the drop.
            spec: root.poured ? Object.assign({}, rest, {
                shadow: rest.shadow * Logic.dropShadow(morph.position),
                rimDamp: 1 + (rest.rimDamp - 1) * morph.progress,
                edgeLight: rest.edgeLit * (root.lit ? 1 : 1 - morph.progress)
            }) : root.lit ? Object.assign({}, rest, { edgeLight: rest.edgeLit }) : rest
            merge: root.lobes.merge
            backdrop: snapshot.texture
            // clear resolves against spec, so it follows the token's clear veil.
            tint: fade ? { attached: { top: fade.length }, overscan: fade.from, startVeil: fade.start, endVeil: fade.end }
                : root.trigger && root.grown < 1 ? { from: [0, 0], to: [0, 0], startVeil: veil, endVeil: veil } : "clear"
            progress: root.trigger ? 1 : root.shownInPlace
            shapes: root.lobes.lobes.map(l => ({ x: l.x + root.card.x - box.x, y: l.y + root.card.y - box.y, width: l.width, height: l.height, metrics: root.corners }))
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
            role: "panel"
            material: "glass"
            // the LiquidGlass above paints it, split into lobes.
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
                                    onTextEdited: root.query = text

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

                    // the results lobe is drawn once behind this viewport;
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
                    // to the two lobes (in this item's px), so rows behind
                    // the field stay inside the glass through the waist.
                    Primitives.ScrollEdge {
                        id: edge
                        z: 1
                        target: list
                        bandTop: header.height + 12
                        bandBottom: 32
                        clipMerge: Design.Theme.t.liquidGlass.merge
                        clipShapes: [
                            { x: -panel.inset, y: -panel.inset, width: stack.width, height: stack.seam, metrics: panel.metrics },
                            { x: -panel.inset, y: stack.seam - panel.inset, width: stack.width, height: stack.height - stack.seam, metrics: panel.metrics }
                        ]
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
