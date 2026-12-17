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
// lobes are the shared `clear` tint (../docs/refs/3-home-clear.jpg), with the
// launcher's stronger veil (launcherGlass): it's tall and floats over busy
// windows. every label, symbol and highlight takes the panel's vibrant ink
// (Frame.ink, launcherInk / launcherInkDark), flipped light or dark by what's
// under the whole face. the field and back button are flat light fills on
// it, never a second glass: apple avoids glass on glass (wwdc25 219). until
// the snapshot lands and the ink is picked, the panel is transparent and takes
// no taps, but it already has keyboard focus, so typing and escape work from
// the first frame; only activation waits.
//
// all ranking and "what does this row do" lives in results.ts/commands.ts
// (compiled to LauncherLogic.js); this file only supplies live data (apps,
// audio sinks), renders rows, and performs the action a row carries.
//
// lives on the overlay layer so it opens above fullscreen games; niri covers
// the top layer with focused fullscreen windows.
//
// @prop isOpen - controlled by the shell; the launcher never opens itself
// @prop requestedQuery - prefilled search text (ipc `launcher search`)
// @signal closeRequested - escape at the root, backdrop tap, or after an action ran

import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire
import Quickshell.Wayland
import "../design" as Design
import "../primitives" as Primitives
import "../symbols" as Symbols
import "LauncherLogic.js" as Logic

PanelWindow {
    id: root

    required property var screen
    property bool isOpen: false
    // text to start with when opened (or changed while open), from ipc.
    property string requestedQuery: ""

    signal closeRequested

    // snapshot of DesktopEntries as plain objects, rebuilt when entries change.
    // why: results.ts is plain js and must not depend on qml object types.
    property var apps: []
    property string query: ""
    // the steps entered so far, root first. each is { scope, title }.
    property var trail: [{ scope: { kind: "root" }, title: "" }]
    readonly property var current: trail[trail.length - 1]
    property int currentIndex: 0

    // dynamic choices for "choose" commands, keyed by provider name.
    readonly property var providers: ({ "audio-sinks": audioSinks() })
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
        apps = next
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
        // nothing runs from a panel the user can't see yet.
        if (!stack.shown) return
        const action = row.action
        if (action.kind === "enter") {
            trail = trail.concat([{ scope: action.scope, title: action.title }])
            query = ""
            currentIndex = 0
            report("entered", row)
            return
        }
        if (action.kind === "launch") {
            const entry = DesktopEntries.byId(action.appId)
            if (!entry) {
                report("missing", row)
                return
            }
            entry.execute()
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
            currentIndex = 0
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

    // keep the sink list live while the output-device step is open.
    PwObjectTracker {
        objects: Pipewire.nodes.values
    }

    onIsOpenChanged: {
        if (isOpen) {
            reset()
            query = requestedQuery
            search.forceActiveFocus()
        }
    }
    onRequestedQueryChanged: {
        if (isOpen && requestedQuery.length > 0) {
            reset()
            query = requestedQuery
        }
    }
    onQueryChanged: currentIndex = 0

    Component.onCompleted: rebuildApps()
    Connections {
        target: DesktopEntries.applications
        function onValuesChanged(): void { root.rebuildApps() }
    }

    anchors {
        top: true
        bottom: true
        left: true
        right: true
    }
    visible: isOpen
    color: "transparent"
    exclusiveZone: 0

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-launcher"
    // keyboard only while open, so typing goes to the search field.
    WlrLayershell.keyboardFocus: isOpen ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None

    // no taps until the glass shows: an invisible panel mustn't eat them.
    mask: Region {
        item: stack.shown ? everything : nothing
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

    // the window sits below the bar's reserved strip (top edge only), so its
    // origin on the output is whatever height it lost.
    Primitives.GlassBackdrop {
        id: snapshot
        screen: root.screen
        mapped: root.visible
        outputOrigin: Qt.point(0, root.screen.height - root.height)
    }

    // tapping outside the panel closes it.
    MouseArea {
        anchors.fill: parent
        onClicked: root.closeRequested()
    }

    Item {
        id: stack
        // macos spotlight scale: compact, and only as tall as its rows. the top
        // edge stays put while the list grows or shrinks, so typing doesn't
        // make the search field jump.
        readonly property int maxHeight: Math.min(root.screen.height - Design.Theme.t.space8 * 2, 480)
        readonly property int chromeHeight: panel.inset * 2 + header.height + column.spacing
        readonly property int emptyHeight: 44
        // where the lobes meet: halfway through the gap under the header.
        readonly property real seam: panel.inset + header.height + column.spacing / 2

        anchors.horizontalCenter: parent.horizontalCenter
        y: Math.round((root.screen.height - maxHeight) / 2)
        width: Math.min(root.screen.width - Design.Theme.t.space8 * 2, 460)
        height: Math.min(maxHeight, chromeHeight + Math.max(emptyHeight, list.contentHeight))
        // hidden, not invisible, while the snapshot is taken and the ink
        // picked: the search field keeps focus and takes keys.
        readonly property bool shown: snapshot.revealed && panel.inkReady
        opacity: shown ? 1 : 0

        // swallow taps on the panel so they don't reach the close backdrop.
        MouseArea { anchors.fill: parent }

        Primitives.LiquidGlass {
            anchors.fill: parent
            anchors.margins: -spec.spill
            spec: panel.spec
            merge: spec.merge
            backdrop: snapshot.texture
            // clear resolves against spec, so it takes launcherGlass's veil.
            tint: panel.tint
            shapes: [
                { x: 0, y: 0, width: stack.width, height: stack.seam, metrics: panel.metrics },
                { x: 0, y: stack.seam, width: stack.width, height: stack.height - stack.seam, metrics: panel.metrics }
            ]
        }

        Primitives.Frame {
            id: panel
            anchors.fill: parent
            role: "panel"
            material: "glass"
            // the LiquidGlass above paints it, split into lobes; this frame
            // only samples the same backdrop, veil and tint for its ink.
            grouped: true
            backdrop: snapshot.texture
            tint: "clear"
            spec: Design.Theme.t.launcherGlass
            lightInk: Design.Theme.t.launcherInk
            darkInk: Design.Theme.t.launcherInkDark
            // header controls: lighter fills over the glass (refs/6's selected
            // capsule), a white hairline, and a ring in the ink's tone when
            // focused. flat, so no glass on glass. the fill stays faint: more
            // white washes out the placeholder under light ink.
            readonly property var lens: ({
                fill: Qt.rgba(1, 1, 1, 0.08),
                hover: Qt.rgba(1, 1, 1, 0.12),
                pressed: Qt.rgba(1, 1, 1, 0.18),
                line: Qt.rgba(1, 1, 1, 0.16),
                ring: inkTone === "dark" ? Qt.rgba(0, 0, 0, 0.55) : Qt.rgba(1, 1, 1, 0.55)
            })

            Item {
                anchors.fill: parent

                Column {
                    id: column
                    anchors.fill: parent
                    spacing: Design.Theme.t.space2

                    Row {
                        id: header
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
                                color: panel.ink.fg
                            }

                            MouseArea {
                                id: backTap
                                anchors.fill: parent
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
                                    color: panel.ink.fg
                                    selectionColor: panel.ink.fill
                                    font.family: Design.Theme.t.fontSans
                                    renderType: TextInput.NativeRendering
                                    font.pixelSize: Design.Theme.t.bodyMd
                                    clip: true
                                    text: root.query
                                    onTextEdited: root.query = text

                                    function activateCurrent(): void {
                                        if (root.rows.length > 0) root.activate(root.rows[Math.min(root.currentIndex, root.rows.length - 1)])
                                    }

                                    Keys.onEscapePressed: root.back()
                                    Keys.onUpPressed: root.currentIndex = Math.max(0, root.currentIndex - 1)
                                    Keys.onDownPressed: root.currentIndex = Math.min(root.rows.length - 1, root.currentIndex + 1)
                                    Keys.onReturnPressed: activateCurrent()
                                    Keys.onEnterPressed: activateCurrent()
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
                                    ink: panel.ink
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
                        width: parent.width
                        height: parent.height - header.height - parent.spacing
                        rows: root.rows
                        currentIndex: root.currentIndex
                        outer: panel.metrics
                        ink: panel.ink
                        onActivated: function(row) { root.activate(row) }
                        onCurrentIndexChanged: positionViewAtIndex(currentIndex, ListView.Contain)
                    }
                }

                Primitives.T {
                    anchors.horizontalCenter: parent.horizontalCenter
                    anchors.bottom: parent.bottom
                    anchors.bottomMargin: (stack.emptyHeight - height) / 2
                    visible: root.rows.length === 0
                    ink: panel.ink
                    tone: "muted"
                    text: "no matches"
                }
            }
        }
    }
}
