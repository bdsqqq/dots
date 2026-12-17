// NetworkModule.qml
// the wi-fi provider: headless, one per shell (verticals/Registry.qml owns it).
// reads Quickshell.Networking's network objects into a plain `readback`, and
// runs whatever verticals/wifi.ts already checked. no polling for state: the
// readback is a binding over NetworkManager's live objects. see
// docs/CONTROLS.md, "the vertical owns behavior".
//
// two writes bypass Quickshell on purpose:
// - the radio: Quickshell's `wifiEnabled` setter caches the new value before
//   the D-Bus write and only logs a failure, so it would read as applied even
//   when NetworkManager refused. busctl does the Set, then a Get; only that
//   Get, keyed by request id, settles the request (`radio`).
// - rescan: Quickshell rate-limits RequestScan and never says if a scan ran.
//   busctl reads the device's LastScan, requests a scan, then watches LastScan
//   until it moves (`scans`); wifi.ts applies on a newer LastScan.
//
// provider contract (what Registry.qml uses):
//   readback                 plain data; verticals/wifi.ts `adopt` turns it into state
//   dispatch(request, op, target)   start a checked request; returns nothing
//   settled(request)         the request finished; drop its watchers and readbacks
//   hold(key, on)            keep the scanner on while some view lists networks
//   failed(request, reason)  the driver refused or errored for that request

import Quickshell
import Quickshell.Io
import Quickshell.Networking
import QtQuick

QtObject {
    id: provider

    signal failed(string request, string reason)

    // WifiSecurityType's enum, in declaration order (quickshell 0.3.2).
    readonly property var securityNames: ["Wpa3SuiteB192", "Sae", "Wpa2Eap", "Wpa2Psk", "WpaEap", "WpaPsk", "StaticWep", "DynamicWep", "Leap", "Owe", "Open", "Unknown"]

    readonly property var device: {
        const list = Networking.devices.values
        for (let i = 0; i < list.length; i++) {
            if (list[i] && list[i].type === DeviceType.Wifi) return list[i]
        }
        return null
    }

    // request id → WirelessEnabled read back after that request's Set.
    property var radio: ({})
    // request id → { before, latest } LastScan, for rescans.
    property var scans: ({})

    // touching Networking here also starts its backend, which is lazy.
    readonly property var readback: {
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
        const next = Object.assign({}, provider[map])
        if (value === undefined) delete next[request]
        else next[request] = value
        provider[map] = next
    }

    // ---- connect: one watcher, owned by one request, dropped on settlement.
    property var watched: null
    property string watchedRequest: ""
    property Connections failures: Connections {
        target: provider.watched
        ignoreUnknownSignals: true
        function onConnectionFailed(reason) {
            const request = provider.watchedRequest
            provider.watched = null
            provider.watchedRequest = ""
            provider.failed(request, reason === ConnectionFailReason.NoSecrets ? "credentials" : "driver")
        }
    }

    // ---- radio: Set, then Get, both on NetworkManager's own object.
    readonly property var nmArgs: ["org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", "WirelessEnabled"]
    property string radioRequest: ""
    property bool radioWant: false
    property Process radioWrite: Process {
        command: ["busctl", "set-property"].concat(provider.nmArgs).concat(["b", provider.radioWant ? "true" : "false"])
        stderr: StdioCollector { id: radioWriteErr }
        onExited: function(code) {
            const request = provider.radioRequest
            if (!request) return // settled (timed out) meanwhile
            if (code !== 0) {
                console.warn("wifi: WirelessEnabled Set failed for", request, radioWriteErr.text.trim())
                provider.radioRequest = ""
                provider.failed(request, radioWriteErr.text.indexOf("ccess") !== -1 ? "denied" : "driver")
                return
            }
            radioRead.running = true
        }
    }
    property Process radioRead: Process {
        command: ["busctl", "get-property"].concat(provider.nmArgs)
        stdout: StdioCollector { id: radioReadOut }
        onExited: function(code) {
            const request = provider.radioRequest
            provider.radioRequest = ""
            if (!request) return
            const m = /^b (true|false)/.exec(radioReadOut.text.trim())
            if (code !== 0 || !m) { provider.failed(request, "driver"); return }
            provider.put("radio", request, m[1] === "true")
        }
    }

    // ---- rescan: LastScan before, RequestScan, then LastScan until it moves.
    property string scanRequest: ""
    property Process scanRun: Process {
        // prints "before <ms>", then "latest <ms>" whenever LastScan changes,
        // until it passes before or 18s go by. RequestScan may be refused
        // (rate limit, busy); a scan landing in time still counts.
        command: ["sh", "-c", [
            "dev=$(busctl call org.freedesktop.NetworkManager /org/freedesktop/NetworkManager org.freedesktop.NetworkManager GetDeviceByIpIface s \"$1\" | cut -d'\"' -f2); [ -n \"$dev\" ] || exit 3",
            "ls() { busctl get-property org.freedesktop.NetworkManager \"$dev\" org.freedesktop.NetworkManager.Device.Wireless LastScan | cut -d' ' -f2; }",
            "b=$(ls) || exit 4; echo \"before $b\"",
            "busctl call org.freedesktop.NetworkManager \"$dev\" org.freedesktop.NetworkManager.Device.Wireless RequestScan 'a{sv}' 0 >/dev/null 2>&1 || echo refused",
            "i=0; while [ $i -lt 36 ]; do sleep 0.5; l=$(ls) || exit 4; echo \"latest $l\"; [ \"$l\" -gt \"$b\" ] && exit 0; i=$((i+1)); done"
        ].join("\n"), "wifi-rescan", provider.device ? provider.device.name : ""]
        stdout: SplitParser {
            onRead: function(line) {
                const request = provider.scanRequest
                const m = /^(before|latest) (-?\d+)$/.exec(line.trim())
                if (!m || !request) return
                const prev = provider.scans[request]
                const v = Number(m[2])
                provider.put("scans", request, m[1] === "before" ? { before: v, latest: v } : { before: prev ? prev.before : v, latest: v })
            }
        }
        onExited: function(code) {
            const request = provider.scanRequest
            if (code !== 0 && request) provider.failed(request, "driver")
        }
    }

    // ---- scanner holds: views that list networks keep the scanner on, so
    // unknown inactive networks show (Quickshell hides them otherwise). a hold
    // ends on release, radio off, or after holdMs without a refresh.
    readonly property int holdMs: 120000
    property var holds: ({})
    readonly property bool holding: Object.keys(holds).length > 0
    readonly property bool scannerWanted: holding && Networking.wifiEnabled && device !== null
    onScannerWantedChanged: if (device) device.scannerEnabled = scannerWanted
    onDeviceChanged: if (device) device.scannerEnabled = scannerWanted
    property Connections radioOff: Connections {
        target: Networking
        function onWifiEnabledChanged() { if (!Networking.wifiEnabled) provider.holds = ({}) }
    }
    property Timer holdExpiry: Timer {
        interval: 5000
        repeat: true
        running: provider.holding
        onTriggered: {
            const now = Date.now()
            const next = {}
            for (const k in provider.holds) if (provider.holds[k] > now) next[k] = provider.holds[k]
            if (Object.keys(next).length !== Object.keys(provider.holds).length) provider.holds = next
        }
    }

    function hold(key: string, on: bool): void {
        const next = Object.assign({}, holds)
        if (on && Networking.wifiEnabled) next[key] = Date.now() + holdMs
        else delete next[key]
        holds = next
    }

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setEnabled") {
            radioRequest = request
            radioWant = target
            radioWrite.running = true
        } else if (op === "connect") {
            const n = target ? networkMatching(target) : null
            if (!n) { failed(request, "disappeared"); return }
            watched = n
            watchedRequest = request
            n.connect()
        } else if (op === "rescan") {
            if (!device) { failed(request, "disappeared"); return }
            scanRequest = request
            scanRun.running = true
        }
    }

    function settled(request: string): void {
        if (watchedRequest === request) { watched = null; watchedRequest = "" }
        if (scanRequest === request) { scanRun.running = false; scanRequest = "" }
        if (radioRequest === request) radioRequest = ""
        if (request in radio) put("radio", request, undefined)
        if (request in scans) put("scans", request, undefined)
    }
}
