// NetworkModule.qml
// the wi-fi provider: headless, one per shell (verticals/Registry.qml owns it).
// reads Quickshell.Networking's network objects into a plain `readback`, and
// runs whatever verticals/wifi.ts already checked. no polling for state:
// `latest` is a binding over NetworkManager's live objects. see
// docs/CONTROLS.md, "the vertical owns behavior".
//
// `readback` follows `latest`. what a request can settle on (`settling`, the
// driver's word) is published at once and in order, however briefly it holds;
// the rest of the list at most once per `burstMs`: networks come and go one by
// one, and every publish remakes a list's rows. a view opening and a request
// being sent (Registry.qml catchUp) call `refresh`.
//
// two writes bypass Quickshell on purpose:
// - the radio: Quickshell's `wifiEnabled` setter caches the new value before
//   the D-Bus write and only logs a failure, so it would read as applied even
//   when NetworkManager refused. busctl does the Set, then Gets until the
//   value matches or a ~3s grace ends (rfkill state lands via udev after the
//   Set); those Gets, keyed by request id, settle the request (`radio`).
// - rescan: Quickshell rate-limits RequestScan and never says if a scan ran.
//   busctl reads the device's LastScan, requests a scan, then watches LastScan
//   until it moves (`scans`); wifi.ts applies on a newer LastScan.
//
// provider contract (what Registry.qml uses):
//   readback                 plain data; verticals/wifi.ts `adopt` turns it into state
//   refresh()                bring `readback` up to date now
//   dispatch(request, op, target)   start a checked request; returns nothing
//   settled(request)         the request finished; drop its watchers and readbacks
//   hold(key, on)            keep the scanner on while some view lists networks
//                            (a rescan also holds it briefly, for ipc readers)
//   failed(request, reason)  the driver refused or errored for that request

import Quickshell
import Quickshell.Io
import Quickshell.Networking
import QtQuick

import "verticals" as Verticals
import "verticals/Logic.js" as Logic

QtObject {
    id: provider

    signal failed(string request, string reason)
    // what the driver said about the failure it tells of next (Registry.qml report).
    property string failedWhy: ""

    // WifiSecurityType's enum, in declaration order (quickshell 0.3.2).
    readonly property var securityNames: ["Wpa3SuiteB192", "Sae", "Wpa2Eap", "Wpa2Psk", "WpaEap", "WpaPsk", "StaticWep", "DynamicWep", "Leap", "Owe", "Open", "Unknown"]

    readonly property var device: {
        const list = Networking.devices.values
        for (let i = 0; i < list.length; i++) {
            if (list[i] && list[i].type === DeviceType.Wifi) return list[i]
        }
        return null
    }

    // every adapter, cables too, for the bar's icon (verticals/bar.ts): `device`
    // is the one the controls act on.
    readonly property var links: {
        const adapters = []
        const list = Networking.devices.values
        for (let i = 0; i < list.length; i++) {
            const d = list[i]
            if (!d || d.type !== DeviceType.Wifi && d.type !== DeviceType.Wired) continue
            const wifi = d.type === DeviceType.Wifi
            const objects = wifi && d.networks ? d.networks.values : []
            const networks = []
            for (let k = 0; k < objects.length; k++) {
                const n = objects[k]
                if (n) networks.push({ signal: n.signalStrength, connected: n.connected, connecting: n.state === ConnectionState.Connecting })
            }
            adapters.push({ wifi: wifi, connected: d.connected, networks: networks })
        }
        return Logic.statusLinks(adapters, Networking.wifiEnabled)
    }

    // request id → WirelessEnabled read back after that request's Set.
    property var radio: ({})
    // request id → { before, latest } LastScan, for rescans.
    property var scans: ({})

    property var readback: null
    property bool publishing: false
    function refresh(): void {
        // a view can take a hold from inside a publish (its radio came on);
        // what that changes comes after (`switchScanner`).
        if (publishing) return
        if (due) {
            due = false
            burst.apply({ timer: 0 })
        }
        const next = read()
        if (JSON.stringify(next) === JSON.stringify(readback)) return
        publishing = true
        try { readback = next } finally { publishing = false }
    }
    // before anyone reads it: a view never opens on "loading" for this.
    Component.onCompleted: refresh()

    // the scanner's switch shows or hides every network within one call, but a
    // scan's results are a D-Bus message each, so Qt.callLater would publish
    // each. no window can hold all of a scan; counted from the first change and
    // never extended, this one caps the rate at one list per 60Hz frame.
    readonly property int burstMs: 16
    property bool due: false
    property Verticals.WatchWait burst: Verticals.WatchWait { onTriggered: provider.refresh() }

    // touching Networking here also starts its backend, which is lazy.
    readonly property var latest: read()
    // the sample before `latest`, published or not: what came and went counts.
    property var seen: null
    onLatestChanged: {
        const prior = seen
        seen = latest
        if (!readback) return
        if (!publishing && settling(prior) !== settling(latest)) { refresh(); return }
        if (due) return
        due = true
        burst.apply({ timer: burstMs })
    }
    // all that wifi.ts settles on besides `radio` and `scans` (`put`): whether
    // there is wi-fi, what is joined, and the network a join waits for.
    function settling(r: var): string {
        const rows = r.networks.filter(n => n.connected || watchedRequest !== "" && n.name === watchedName)
        return JSON.stringify([r.backend, r.device, r.enabled, rows.map(n => [n.name, n.security, n.known, n.profiles, n.connected])])
    }

    function read(): var {
        const d = device
        const nets = []
        const objects = d && d.networks ? d.networks.values : []
        for (let i = 0; i < objects.length; i++) {
            const n = objects[i]
            if (!n) continue
            nets.push({
                name: n.name,
                signal: n.signalStrength,
                security: securityNames[n.security] ?? "Unknown",
                known: n.known,
                profiles: provider.profilesOf(n),
                connected: n.connected,
                connecting: n.state === ConnectionState.Connecting
            })
        }
        return {
            backend: Networking.backend !== NetworkBackendType.None,
            device: d !== null,
            enabled: Networking.wifiEnabled,
            hardware: Networking.wifiHardwareEnabled,
            scanning: d ? d.scannerEnabled : false,
            networks: nets,
            radio: radio,
            scans: scans
        }
    }

    function profilesOf(n: var): var {
        const list = n.nmSettings ?? []
        const out = []
        for (let i = 0; i < list.length; i++) if (list[i] && list[i].uuid) out.push(list[i].uuid)
        return out.sort()
    }

    function sameList(a: var, b: var): bool {
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
        return true
    }

    // the exact network a connect named: same SSID, security and saved profiles.
    function networkMatching(t: var): var {
        const objects = device && device.networks ? device.networks.values : []
        for (let i = 0; i < objects.length; i++) {
            const n = objects[i]
            if (!n || n.name !== t.name) continue
            if ((securityNames[n.security] ?? "Unknown") !== t.security) continue
            if (n.known && !sameList(profilesOf(n), t.profiles)) continue
            if (!n.known && t.profiles.length > 0) continue
            return n
        }
        return null
    }

    function put(map: string, request: string, value: var): void {
        // an unchanged sample changes nothing: don't wake the readback (and
        // the whole network list) for it.
        const cur = provider[map][request]
        if (value === undefined ? !(request in provider[map]) : JSON.stringify(cur) === JSON.stringify(value)) return
        const next = Object.assign({}, provider[map])
        if (value === undefined) delete next[request]
        else next[request] = value
        provider[map] = next
        if (value !== undefined) refresh()
    }

    // what the driver says about a request comes after what it already
    // changed: a join that just worked isn't failed by a late error.
    function fail(request: string, reason: string, why = ""): void {
        refresh()
        failedWhy = why
        failed(request, reason)
    }

    // ---- connect: one watcher, owned by one request, dropped on settlement.
    property var watched: null
    property string watchedRequest: ""
    property string watchedName: "" // `watched` is null once its network goes
    property Connections failures: Connections {
        target: provider.watched
        ignoreUnknownSignals: true
        function onConnectionFailed(reason) {
            const request = provider.watchedRequest
            provider.watched = null
            provider.watchedRequest = ""
            provider.fail(request, reason === ConnectionFailReason.NoSecrets ? "credentials" : "driver", "NetworkManager: " + ConnectionFailReason.toString(reason))
        }
    }

    // ---- driver runs: one Process per request, created at dispatch and
    // destroyed when it exits or its request settles. each run carries its
    // request id and tags every line with it, so an expired run (timed out,
    // superseded by a retry) can't settle or fail a newer request: its lines
    // and exit are ignored, and settlement kills it. (one shared Process
    // would queue a retry behind the old run's exit.)
    property var runs: ({}) // request id → Process
    property Component runner: Component {
        Process {
            id: run
            property string request: ""
            // false once its request settled: lines and exit are ignored.
            property bool live: true
            stdout: SplitParser {
                onRead: function(line) { if (run.live) provider.onDriverLine(run.request, line) }
            }
            onExited: function(code) {
                // a live run that failed without saying why: driver error.
                if (run.live && code !== 0) provider.fail(run.request, "driver", "exited " + code)
                provider.forget(run)
            }
        }
    }
    function startRun(request: string, script: string, args: var): void {
        const p = runner.createObject(provider, { request: request, command: ["sh", "-c", script, "wifi-" + request, request].concat(args) })
        const next = Object.assign({}, runs)
        next[request] = p
        runs = next
        p.running = true
    }
    function forget(p: var): void {
        if (runs[p.request] === p) {
            const next = Object.assign({}, runs)
            delete next[p.request]
            runs = next
        }
        p.destroy()
    }
    // the request settled (applied, failed, timed out): stop its run.
    function expireRun(request: string): void {
        const p = runs[request]
        if (!p) return
        p.live = false
        if (p.running) p.running = false // killed; its exit only cleans up
        else forget(p)
    }
    function onDriverLine(request: string, line: string): void {
        const d = Logic.wifiDriverLine(line, request)
        if (!d) return
        if (d.failed) { fail(request, d.failed, line.slice(request.length + 1)); return }
        if (d.radio) { put("radio", request, d.radio); return }
        if (d.scan) {
            const prev = scans[request]
            const next = d.scan === "before" ? { before: d.at, latest: d.at } : { before: prev ? prev.before : d.at, latest: d.at }
            put("scans", request, next)
            // a scan landed: keep discovery on a while, so `controls read` lists unknown networks.
            if (next.latest > next.before) holdFor("rescan", Logic.wifiRescanHoldMs)
        }
    }

    // ---- radio: Set on NetworkManager's own object, then Get until it
    // matches or the grace runs out. NM's getter folds in rfkill state udev
    // reports after the Set returns, so an early mismatch prints `read` (still
    // pending) and only the last one prints `final` (wifi.ts: denied).
    // $1 request id, $2 true|false.
    readonly property string radioScript: [
        "nm='org.freedesktop.NetworkManager /org/freedesktop/NetworkManager org.freedesktop.NetworkManager WirelessEnabled'",
        "if ! out=$(busctl set-property $nm b \"$2\" 2>&1); then echo \"$1 error $(printf '%s' \"$out\" | tr '\\n' ' ')\"; exit 0; fi",
        "i=0; while :; do v=$(busctl get-property $nm | cut -d' ' -f2) || { echo \"$1 error get-property failed\"; exit 0; }",
        "  [ \"$v\" = \"$2\" ] && { echo \"$1 read $v\"; exit 0; }",
        "  i=$((i+1)); [ $i -ge " + Math.round(Logic.wifiRadioGraceMs / 250) + " ] && { echo \"$1 final $v\"; exit 0; }",
        "  echo \"$1 read $v\"; sleep 0.25; done"
    ].join("\n")

    // ---- rescan: LastScan before, RequestScan, then LastScan until it moves.
    // prints "before <ms>", then "latest <ms>" whenever LastScan changes,
    // until it passes before or 18s go by. RequestScan may be refused
    // (rate limit, busy); a scan landing in time still counts.
    // $1 request id, $2 interface.
    readonly property string scanScript: [
        "dev=$(busctl call org.freedesktop.NetworkManager /org/freedesktop/NetworkManager org.freedesktop.NetworkManager GetDeviceByIpIface s \"$2\" | cut -d'\"' -f2); [ -n \"$dev\" ] || { echo \"$1 error no device\"; exit 0; }",
        "ls() { busctl get-property org.freedesktop.NetworkManager \"$dev\" org.freedesktop.NetworkManager.Device.Wireless LastScan | cut -d' ' -f2; }",
        "b=$(ls) || { echo \"$1 error LastScan unreadable\"; exit 0; }; echo \"$1 before $b\"",
        "busctl call org.freedesktop.NetworkManager \"$dev\" org.freedesktop.NetworkManager.Device.Wireless RequestScan 'a{sv}' 0 >/dev/null 2>&1 || true",
        "i=0; while [ $i -lt 36 ]; do sleep 0.5; l=$(ls) || { echo \"$1 error LastScan unreadable\"; exit 0; }; echo \"$1 latest $l\"; [ \"$l\" -gt \"$b\" ] && exit 0; i=$((i+1)); done"
    ].join("\n")

    // ---- discovery holds: views that list networks keep the scanner on, so
    // unknown inactive networks show (Quickshell hides them otherwise); a
    // rescan holds it for rescanHoldMs after its scan lands. key → expiry;
    // a hold ends on release, radio off, or expiry.
    property var holds: ({})
    readonly property bool holding: Object.keys(holds).length > 0
    readonly property bool scannerWanted: holding && Networking.wifiEnabled && device !== null
    // not inside a publish: `latest` may be mid-change, and would miss this one.
    onScannerWantedChanged: if (publishing) Qt.callLater(switchScanner); else switchScanner()
    onDeviceChanged: switchScanner()
    function switchScanner(): void { if (device) device.scannerEnabled = scannerWanted }
    property Connections radioOff: Connections {
        target: Networking
        function onWifiEnabledChanged() { if (!Networking.wifiEnabled) provider.holds = ({}) }
    }
    // each second, by the wall clock: a hold that ran out while the device slept
    // ends right after it wakes. one shot at the expiry would sleep too.
    property Timer holdExpiry: Timer {
        interval: 1000
        repeat: true
        running: provider.holding
        onTriggered: {
            const next = Logic.wifiPruneHolds(provider.holds, Date.now())
            if (Object.keys(next).length !== Object.keys(provider.holds).length) provider.holds = next
        }
    }

    function hold(key: string, on: bool): void {
        // a tile showing the state lists no networks: no scanner.
        if (key.indexOf("card:") === 0) return
        // now, not next frame: the view opens on the whole list.
        if (on) { holdFor(key, Logic.wifiHoldMs); refresh(); return }
        const next = Object.assign({}, holds)
        delete next[key]
        holds = next
    }
    function holdFor(key: string, ms: int): void {
        if (!Networking.wifiEnabled) return
        const next = Object.assign({}, holds)
        next[key] = Date.now() + ms
        holds = next
    }

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setEnabled") {
            startRun(request, radioScript, [target ? "true" : "false"])
        } else if (op === "connect") {
            const n = target ? networkMatching(target) : null
            if (!n) { failed(request, "disappeared"); return }
            watched = n
            watchedRequest = request
            watchedName = n.name
            n.connect()
        } else if (op === "rescan") {
            if (!device) { failed(request, "disappeared"); return }
            // ipc rescans have no view holding discovery: hold it through
            // the scan and rescanHoldMs past it (refreshed when it lands).
            holdFor("rescan", Logic.wifiRescanHoldMs)
            startRun(request, scanScript, [device.name])
        }
    }

    function settled(request: string): void {
        if (watchedRequest === request) { watched = null; watchedRequest = "" }
        // an expired run is killed; its exit and lines are already ignored.
        expireRun(request)
        // settlement can run inside `latest`'s own change: clear after it, or
        // the binding loops and keeps the stale sample.
        Qt.callLater(() => {
            if (request in radio) put("radio", request, undefined)
            if (request in scans) put("scans", request, undefined)
        })
    }
}
