// ControlCenter.qml
// the control center: a right-aligned grid of five clear glass tiles over a
// snapshot of the output taken as the window maps (primitives/GlassBackdrop.qml).
// four 88px columns, 12px gaps, 16px padding (420); a 2×2 connectivity tile
// (wi-fi and bluetooth radios, status), two 2×1 pills (output, battery), then
// 4×1 display and sound slider cards. narrow screens get two columns, every
// tile spanning both (controlcenter/grid.ts). see docs/MATERIAL.md,
// "control center · 1280×800 landscape".
//
// the tiles stay separate lenses: merge 0 is a plain minimum, so each 12px gap
// stays open (shadow, no face or rim; primitives/glass.ts), and no slab joins
// them. one painter draws all five outlines behind the scrolling grid; the
// window takes taps only over the tiles. inline detail (accordions) grows a
// tile down and pushes the tiles below; slice E replaces it with expansion
// and pickers.
//
// @prop isOpen - controlled by the shell

import Quickshell
import Quickshell.Wayland
import Quickshell.Services.Pipewire
import QtQuick
import QtQuick.Layouts

import "controls" as Controls
import "controlcenter/GridLogic.js" as Grid
import "design" as Design
import "primitives" as Primitives

PanelWindow {
    id: controlCenter

    // PanelWindow already has `screen`; redeclaring it as a var shadowed the
    // window's own, so the snapshot could sample another output.
    required screen
    property bool isOpen: false
    // verticals/Registry.qml, shared by every screen. wi-fi reads and writes
    // through it; the other tiles still use their modules until D2b.
    required property var registry
    // { id, seq } from `controls detail`; until one detail card exists (E2),
    // wi-fi's detail is the connectivity tile's inline list.
    property var detailRequest: ({ id: "", seq: 0 })
    onDetailRequestChanged: if (detailRequest.id === "wifi") connectivityExpanded = true
    readonly property var wifi: registry.stateOf("wifi")
    readonly property bool wifiOn: wifi !== null && wifi.enabled
    readonly property var wifiPending: registry.pendingFor("wifi")
    readonly property var wifiNetworks: wifiOn ? wifi.networks : []
    function wifiName(id) {
        const n = wifiNetworks.find(r => r.id === id)
        return n ? n.name : ""
    }
    // "loading" | "unavailable" | "ready": unavailable isn't "off".
    readonly property var wifiAvail: registry.avail["wifi"] ?? { status: "loading" }

    // feedback stays in place, in the tile's own ink: an immediate refusal
    // (`invoke` returned an error) shows for a few seconds on the row or the
    // title; a failed request shows until the panel closes or another finishes.
    property var wifiNote: null // { key: row id | "power", text }
    property string wifiSeenFailure: ""
    readonly property var wifiFailure: {
        const f = registry.failureFor("wifi")
        return f && f.id !== wifiSeenFailure ? f : null
    }
    onIsOpenChanged: if (!isOpen) {
        wifiSeenFailure = wifiFailure ? wifiFailure.id : wifiSeenFailure
        wifiNote = null
    }
    Timer {
        id: wifiNoteClear
        interval: 4000
        onTriggered: controlCenter.wifiNote = null
    }
    // operation-specific text (verticals/wifi.ts wifiMessage): a blocked
    // power-on isn't "needs a password".
    function wifiText(op, reason) {
        return registry.wifiText(op, reason, wifi === null || wifi.hardware !== false)
    }
    function wifiInvoke(key, op, input) {
        const r = registry.invoke("wifi", op, input)
        if (r && r.error) {
            wifiNote = { key: key, text: wifiText(op, r.error) }
            wifiNoteClear.restart()
        } else {
            wifiNote = null
            // a retry clears the old failure's text; the new request owns the row.
            if (wifiFailure) wifiSeenFailure = wifiFailure.id
        }
    }
    // what a network row says under its name, if anything.
    function wifiRowDetail(row) {
        if (wifiNote && wifiNote.key === row.id) return wifiNote.text
        const f = wifiFailure
        if (f && f.op === "connect" && f.input === row.id) return wifiText(f.op, f.reason)
        if (registry.needsCredentials(row)) return "password"
        return ""
    }
    // the rows the list shows: the six strongest. a failure on any other row
    // (gone, or pushed down by signal) shows on the title instead. none while
    // the list is closed: signal readings would rebuild hidden rows and draw.
    readonly property var wifiShown: isOpen && connectivityExpanded ? wifiNetworks.slice(0, 6) : []
    readonly property string wifiTitle: {
        if (wifiPending !== null && wifiPending.op === "setEnabled") return "wi-fi…"
        if (wifiNote && wifiNote.key === "power") return "wi-fi " + wifiNote.text
        if (wifiFailure && wifiFailure.op === "setEnabled") return "wi-fi " + wifiText(wifiFailure.op, wifiFailure.reason)
        // a failure whose row is gone (a joined network that left the list)
        // says so on the title instead of vanishing with the row.
        if (wifiFailure && wifiFailure.op === "connect" && !wifiShown.some(n => n.id === wifiFailure.input))
            return "wi-fi · " + wifiText(wifiFailure.op, wifiFailure.reason)
        if (wifiAvail.status === "loading") return "wi-fi…"
        if (wifiAvail.status === "unavailable") return "wi-fi unavailable"
        if (!wifiOn) return "wi-fi off"
        return wifi.current !== null ? wifiName(wifi.current) : "not connected"
    }

    // the network list is visible: hold wi-fi's scanner so unknown networks
    // show; released when it hides. refreshed while open (the provider drops
    // holds that go quiet, e.g. a screen that vanished).
    readonly property bool wifiListing: isOpen && connectivityExpanded && wifiOn
    readonly property string wifiHoldKey: "controlcenter-" + (screen ? screen.name : "")
    onWifiListingChanged: registry.hold("wifi", wifiHoldKey, wifiListing)
    Component.onDestruction: registry.hold("wifi", wifiHoldKey, false)
    Timer {
        interval: 60000
        repeat: true
        running: controlCenter.wifiListing
        onTriggered: controlCenter.registry.hold("wifi", controlCenter.wifiHoldKey, true)
    }
    property bool soundOutputExpanded: false
    property bool connectivityExpanded: false

    readonly property int panelTopGap: Design.Theme.t.space2
    readonly property int tileInset: Design.Theme.t.space4
    // content heights in; rects out. a tile rests at its span and grows with
    // its inline detail.
    readonly property var grid: Grid.layoutGrid({
        width: width,
        top: panelTopGap,
        connectivity: connectivityContent.implicitHeight,
        output: outputContent.implicitHeight,
        battery: battery.implicitHeight,
        display: 0,
        sound: 0
    })

    anchors {
        top: true
        bottom: true
        right: true
    }

    implicitWidth: Grid.panelWidth(screen.width)

    visible: isOpen
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-control-center"

    exclusiveZone: 0

    // taps land only on the cards, and not at all until the glass shows;
    // everything else on the strip falls through to the windows below.
    mask: Region {
        item: snapshot.revealed ? cardsHit : nothing
    }

    Item {
        id: nothing
        width: 0
        height: 0
    }

    PwObjectTracker {
        objects: [ Pipewire.defaultAudioSink ]
    }

    // anchored right, below any reserved strip at the top: its origin on the
    // output is what it lost on each side.
    Primitives.GlassBackdrop {
        id: snapshot
        screen: controlCenter.screen
        mapped: controlCenter.visible
        outputOrigin: Qt.point(controlCenter.screen.width - controlCenter.width, controlCenter.screen.height - controlCenter.height)
    }

    // the five tiles: each one's rect in the grid and the frame whose
    // resolved radii it wears.
    readonly property var tiles: [
        { rect: grid.connectivity, frame: connectivityCard },
        { rect: grid.output, frame: outputCard },
        { rect: grid.battery, frame: battery.frame },
        { rect: grid.display, frame: brightness.frame },
        { rect: grid.sound, frame: soundCard }
    ]
    // the grid's span in the viewport: scrolling and expansion move it (and
    // the glass with it) over the frozen snapshot; the pixels stay put.
    readonly property real glassTop: grid.connectivity.y - flickable.contentY
    readonly property real glassBottom: glassTop + grid.height - Grid.padding - grid.connectivity.y
    // relative to glassTop and the window's left edge.
    readonly property var glassShapes: tiles.map(tile => ({
        x: tile.rect.x,
        y: tile.rect.y - grid.connectivity.y,
        width: tile.rect.width,
        height: tile.rect.height,
        metrics: tile.frame.metrics
    }))

    // the content inside a tile: side insets, then the tile's own rows.
    component Tile: Primitives.Frame {
        required property var rect
        x: rect.x
        y: rect.y
        width: rect.width
        height: rect.height
        material: "glass"
        grouped: true
        tint: "clear"
        backdrop: snapshot.texture
        padding: 0
        // no Behavior: the glass shapes read the same rects, and inline detail
        // already animates the content height that drives them.
    }

    Item {
        id: stack
        anchors.fill: parent
        // hidden, not invisible, while the snapshot is taken.
        opacity: snapshot.revealed ? 1 : 0

        // one painter for the five outlines, sized to their union plus spill;
        // the window's edge clips whatever has scrolled past it.
        Primitives.LiquidGlass {
            x: -spec.spill
            y: controlCenter.glassTop - spec.spill
            width: parent.width + spec.spill * 2
            height: controlCenter.glassBottom - controlCenter.glassTop + spec.spill * 2
            spec: Design.Theme.t.liquidGlass
            // five separate clear tiles: never join them (docs/MATERIAL.md).
            // merge stays at its default, 0.
            tint: "clear"
            backdrop: snapshot.texture
            shapes: controlCenter.glassShapes
        }

        // the tiles' extent within the viewport: the input region. the gaps
        // between tiles take taps too (a missed tap shouldn't reach the app
        // under the panel); outside the grid falls through.
        Item {
            id: cardsHit
            x: Grid.padding
            y: Math.max(0, controlCenter.glassTop)
            width: parent.width - Grid.padding * 2
            height: Math.max(0, Math.min(parent.height, controlCenter.glassBottom) - y)
        }

        Flickable {
            id: flickable
            anchors.fill: parent
            contentWidth: width
            contentHeight: controlCenter.grid.height
            clip: true
            boundsBehavior: Flickable.StopAtBounds

            // ── connectivity · 2×2: two round radios, then status + disclosure
            Tile {
                id: connectivityCard
                rect: controlCenter.grid.connectivity
                radius: 32

                ColumnLayout {
                    id: connectivityContent
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    // two 1×1 cells: the radios centred in each half.
                    RowLayout {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 100
                        spacing: 0

                        Item {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Controls.RoundToggle {
                                anchors.centerIn: parent
                                ink: connectivityCard.ink
                                label: "wi-fi"
                                symbol: "wifi"
                                offSymbol: "wifi.slash"
                                checked: controlCenter.wifiOn
                                pending: controlCenter.wifiPending !== null && controlCenter.wifiPending.op === "setEnabled"
                                onToggled: function(next) { controlCenter.wifiInvoke("power", "setEnabled", next) }
                            }
                        }

                        Item {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Controls.RoundToggle {
                                anchors.centerIn: parent
                                ink: connectivityCard.ink
                                label: "bluetooth"
                                symbol: "bluetooth"
                                offSymbol: "bluetooth.slash"
                                checked: bluetooth.bluetoothOn
                                pending: bluetooth.togglePending
                                onToggled: bluetooth.togglePower()
                            }
                        }
                    }

                    // status + disclosure: the tile's lower half. tapping it
                    // opens both lists inline (slice E grows the tile instead).
                    Controls.Accordion {
                        id: connectivityDetail
                        Layout.fillWidth: true
                        ink: connectivityCard.ink
                        outer: Object.assign({}, connectivityCard.metrics, { padding: controlCenter.tileInset })
                        stacked: true
                        rowHeight: 76
                        title: controlCenter.wifiTitle
                        detail: !bluetooth.bluetoothOn ? "bluetooth off"
                            : bluetooth.togglePending ? "bluetooth…"
                            : bluetooth.connectedName.length > 0 ? bluetooth.connectedName
                            : bluetooth.scanning ? "scanning" : "bluetooth on"
                        // nothing to list with both radios off.
                        disabled: !controlCenter.wifiOn && !bluetooth.bluetoothOn
                        expanded: controlCenter.connectivityExpanded && !disabled
                        onToggled: function(next) { controlCenter.connectivityExpanded = next }

                        Primitives.T {
                            ink: connectivityCard.ink
                            text: "networks"
                            size: "footnote"
                            tone: "muted"
                            visible: controlCenter.wifiOn
                            Layout.preferredHeight: 28
                            verticalAlignment: Text.AlignBottom
                        }

                        // at most six networks: the strongest, already sorted.
                        Repeater {
                            model: controlCenter.wifiShown

                            Controls.MenuItem {
                                ink: connectivityCard.ink
                                outer: connectivityDetail.outer
                                required property var modelData
                                Layout.fillWidth: true
                                implicitHeight: 44
                                label: controlCenter.wifiPending !== null && controlCenter.wifiPending.input === modelData.id ? "connecting…" : modelData.name
                                detail: controlCenter.wifiRowDetail(modelData)
                                // wifi's bars light up with the signal, like the macOS menu.
                                symbol: "wifi"
                                symbolValue: modelData.signal / 100
                                checked: controlCenter.wifi !== null && controlCenter.wifi.current === modelData.id
                                onSelected: controlCenter.wifiInvoke(modelData.id, "connect", modelData.id)
                            }
                        }

                        Primitives.T {
                            ink: connectivityCard.ink
                            visible: controlCenter.wifiOn && controlCenter.wifiNetworks.length === 0
                            text: "searching…"
                            tone: "muted"
                            size: "footnote"
                            Layout.preferredHeight: 44
                            verticalAlignment: Text.AlignVCenter
                        }

                        RowLayout {
                            visible: bluetooth.bluetoothOn
                            Layout.fillWidth: true
                            Layout.preferredHeight: 44

                            Primitives.T {
                                ink: connectivityCard.ink
                                text: "devices"
                                size: "footnote"
                                tone: "muted"
                                Layout.fillWidth: true
                            }

                            Controls.Button {
                                ink: connectivityCard.ink
                                size: "sm"
                                variant: "ghost"
                                active: bluetooth.scanning
                                text: bluetooth.scanning ? "stop" : "scan"
                                Layout.preferredHeight: 44
                                onClicked: bluetooth.toggleScan()
                            }
                        }

                        Repeater {
                            model: bluetooth.bluetoothOn ? bluetooth.devices : null

                            Controls.MenuItem {
                                ink: connectivityCard.ink
                                outer: connectivityDetail.outer
                                required property var model
                                Layout.fillWidth: true
                                implicitHeight: 44
                                label: model.name
                                detail: bluetooth.connectedDevice === model.mac ? "connected" : "paired"
                                checked: bluetooth.connectedDevice === model.mac
                                onSelected: bluetooth.toggleDevice(model.mac)
                            }
                        }
                    }
                }
            }

            // ── output · 2×1 pill: current sink; opens the sink list inline
            Tile {
                id: outputCard
                rect: controlCenter.grid.output
                radius: controlCenter.soundOutputExpanded ? 32 : 44

                ColumnLayout {
                    id: outputContent
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    Controls.Accordion {
                        id: outputDetail
                        Layout.fillWidth: true
                        ink: outputCard.ink
                        outer: Object.assign({}, outputCard.metrics, { padding: controlCenter.tileInset })
                        stacked: true
                        rowHeight: 88
                        symbol: "airplay.audio"
                        title: "output"
                        detail: Pipewire.defaultAudioSink?.nickname || Pipewire.defaultAudioSink?.description || Pipewire.defaultAudioSink?.name || "none"
                        expanded: controlCenter.soundOutputExpanded
                        onToggled: function(next) { controlCenter.soundOutputExpanded = next }

                        Repeater {
                            model: Pipewire.nodes

                            Controls.MenuItem {
                                ink: outputCard.ink
                                outer: outputDetail.outer
                                required property PwNode modelData
                                visible: modelData.isSink && modelData.audio && !modelData.isStream
                                Layout.fillWidth: true
                                implicitHeight: visible ? 44 : 0
                                label: modelData.nickname || modelData.description || modelData.name || "unknown"
                                checked: modelData === Pipewire.defaultAudioSink
                                onSelected: Pipewire.preferredDefaultAudioSink = modelData
                            }
                        }
                    }
                }
            }

            // ── battery · 2×1 pill: % and power mode; opens the modes inline
            BatteryModule {
                id: battery
                x: controlCenter.grid.battery.x
                y: controlCenter.grid.battery.y
                width: controlCenter.grid.battery.width
                height: controlCenter.grid.battery.height
                frame.tint: "clear"
                frame.backdrop: snapshot.texture
            }

            // ── display · 4×1 slider card
            BrightnessModule {
                id: brightness
                x: controlCenter.grid.display.x
                y: controlCenter.grid.display.y
                width: controlCenter.grid.display.width
                height: controlCenter.grid.display.height
                frame.tint: "clear"
                frame.backdrop: snapshot.texture
            }

            // ── sound · 4×1 slider card: % and on/off switch in a 44px
            // header, a 44px track below.
            Tile {
                id: soundCard
                rect: controlCenter.grid.sound
                // a rounded card like display's, not a pill (refs/12).
                radius: 28

                ColumnLayout {
                    anchors.fill: parent
                    anchors.leftMargin: controlCenter.tileInset
                    anchors.rightMargin: controlCenter.tileInset
                    spacing: 0

                    Controls.CardHeader {
                        id: soundHeader
                        ink: soundCard.ink
                        rowHeight: 44
                        readonly property real level: Math.max(0, Math.min(1, Pipewire.defaultAudioSink?.audio.volume ?? 0))
                        readonly property bool muted: Pipewire.defaultAudioSink?.audio.muted ?? false
                        symbol: muted ? "speaker.slash.fill" : "speaker.wave.3.fill"
                        symbolValue: level
                        title: "sound"
                        detail: muted ? "muted" : ""

                        Primitives.T {
                            ink: soundCard.ink
                            text: Math.round(soundHeader.level * 100) + "%"
                            numeric: true
                            size: "footnote"
                            tone: "muted"
                        }

                        Controls.Switch {
                            ink: soundCard.ink
                            checked: !(Pipewire.defaultAudioSink?.audio.muted ?? true)
                            disabled: !Pipewire.defaultAudioSink?.audio
                            onToggled: function(next) {
                                if (Pipewire.defaultAudioSink?.audio) {
                                    Pipewire.defaultAudioSink.audio.muted = !next;
                                }
                            }
                        }
                    }

                    Controls.Slider {
                        ink: soundCard.ink
                        Layout.fillWidth: true
                        Layout.preferredHeight: 44
                        value: Math.max(0, Math.min(1, Pipewire.defaultAudioSink?.audio.volume ?? 0))
                        enabled: !!Pipewire.defaultAudioSink?.audio
                        onChangeEnd: function(val) {
                            if (Pipewire.defaultAudioSink?.audio) {
                                Pipewire.defaultAudioSink.audio.volume = val;
                            }
                        }
                    }
                }
            }
        }
    }

    // state and actions only: the connectivity tile draws them.
    BluetoothModule { id: bluetooth }
}
