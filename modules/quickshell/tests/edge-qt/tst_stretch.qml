// the launcher's stretch past where it tears off, pulled by niri's stream, whose times
// are the test's own: it is only drawn, and changes nothing of what a release does.
// in the real shell.qml (./ShellCase.qml). ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell

ShellCase {
    id: test
    name: "stretch"

    function initTestCase() { Quickshell.navigation = Quickshell.edgeStream = "1" }
    function cleanupTestCase() { Quickshell.navigation = Quickshell.edgeStream = "" }
    function launcher() { return host("launcher") }
    function morph() { return launcher().data.find(d => "tuning" in d && !("travel" in d)) }
    function look() { const l = launcher(); return { y: l.contentItem.children.find(i => "maxHeight" in i).y + l.card.y } }
    // the top of the panel where it tore off (droplet.ts dropPlace).
    readonly property real homeY: 54
    readonly property var stream: shell?.data.find(d => "stripFor" in d) ?? null
    function streamed(points) {
        cleanup()
        init()
        stream.socket.parser.read('{"Ok":"Handled"}\n')
        verify(shell.edgeStreamReady)
        send("down", 15, 1000)
        for (const [y, t] of points) send("move", y, t)
    }
    function send(phase, y, timeMs) { stream.accept({ phase: phase, x: 640, y: y, timeMs: timeMs, seq: 1, output: "eDP-1", width: 1280, height: 800, scale: 1.5 }) }
    // only the drawing stretches: what a release does is what it did before there was
    // any: pulled to `deep`, held, back in `ms` to 0.95 of it, 0.9 and so on, and let go
    // `rest` later. `via`: niri told of a point half way too. recorded before (6f78a338).
    readonly property var released: ({
        "110 20 5": "o----------",
        "110 20 5 via": "o----------",
        "110 20 60 via": "o----------",
        "110 76 5": "o----------",
        "110 76 5 via": "o----------",
        "110 76 60 via": "oo---------",
        "110 200 5": "o----------",
        "110 200 5 via": "oo---------",
        "110 200 60 via": "oo---------",
        "150 20 5": "ooo--------",
        "150 20 5 via": "ooo--------",
        "150 20 60 via": "ooo--------",
        "150 76 5": "ooo--------",
        "150 76 5 via": "ooo--------",
        "150 76 60 via": "ooooo------",
        "150 200 5": "ooo--------",
        "150 200 5 via": "ooooo------",
        "150 200 60 via": "ooooo------",
        "250 20 5": "oooooo-----",
        "250 20 5 via": "oooooo-----",
        "250 20 60 via": "oooooo-----",
        "250 76 5": "oooooo-----",
        "250 76 5 via": "oooooo-----",
        "250 76 60 via": "ooooooo----",
        "250 200 5": "oooooo-----",
        "250 200 5 via": "ooooooo----",
        "250 200 60 via": "ooooooo----",
        "400 20 5": "oooooooo---",
        "400 20 5 via": "oooooooo---",
        "400 20 60 via": "oooooooo---",
        "400 76 5": "oooooooo---",
        "400 76 5 via": "oooooooo---",
        "400 76 60 via": "oooooooo---",
        "400 200 5": "oooooooo---",
        "400 200 5 via": "oooooooo---",
        "400 200 60 via": "oooooooo---",
        "700 20 5": "ooooooooo--",
        "700 20 5 via": "ooooooooo--",
        "700 20 60 via": "ooooooooo--",
        "700 76 5": "ooooooooo--",
        "700 76 5 via": "ooooooooo--",
        "700 76 60 via": "oooooooooo-",
        "700 200 5": "ooooooooo--",
        "700 200 5 via": "oooooooooo-",
        "700 200 60 via": "oooooooooo-",
        "250 75 5": "oooooo-----"
    })
    function test_release_as_ever_data() {
        const out = []
        for (const deep of [110, 150, 250, 400, 700]) for (const ms of [20, 76, 200]) for (const [via, rest] of [[false, 5], [true, 5], [true, 60]])
            out.push({ tag: [deep, ms, rest].join(" ") + (via ? " via" : ""), deep: deep, ms: ms, via: via, rest: rest })
        // the one it was found by: 250, back to 190 in 75ms.
        out.push({ tag: "250 75 5", deep: 250, ms: 75, via: false, rest: 5 })
        return out
    }
    function test_release_as_ever(d) {
        let got = ""
        for (const part of [0.95, 0.9, 0.85, 0.8, 0.76, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2]) {
            streamed([[90, 1100], [d.deep, 1300]])
            tryVerify(() => launcher().torn)
            const to = d.deep * part
            send("move", d.deep, 1700)
            if (d.via) send("move", (d.deep + to) / 2, 1700 + d.ms / 2)
            send("move", to, 1700 + d.ms)
            send("up", to, 1700 + d.ms + d.rest)
            verify(shell.edgeStreamReady)
            got += shell.surfaces.wanted === "launcher" ? "o" : "-"
        }
        compare(got, released[d.tag])
    }
    // how far it hung before there was any stretch (droplet.ts dropFloat at 6f78a338).
    function hung(position) {
        const x = (position - 1) * 177, over = Math.abs(x)
        return Math.sign(x) * (1 - 1 / (over / 72 + 1)) * 72
    }
    // pulled back below where it tore off, the panel is where it always was, at any
    // speed: never over the screen's top edge.
    function test_retracted_data() { return [5, 10, 30, 80].map(ms => ({ tag: ms + "ms", ms: ms })) }
    function test_retracted(d) {
        streamed([[90, 1100], [150, 1300]])
        const l = launcher()
        tryVerify(() => l.torn && morph().settled && morph().position === 1, 2500)
        let t = 1800
        for (const y of [120, 100, 90, 75, 60, 45, 30, 20]) {
            send("move", y, t += d.ms)
            wait(d.ms)
            // while it still is the panel: the drop's outline is its own.
            if (y > 100 || morph().position < 0.97) continue
            fuzzyCompare(look().y, homeY + hung(l.slide.position), 2.5, "at " + y)
            verify(look().y > 0, "on the screen at " + y)
        }
        send("up", 20, t + 5)
        rest()
        compare(shell.surfaces.wanted, "none")
    }
    // thrown, it goes home from where the stretch was, without a jump.
    function test_let_go_it_stays_put() {
        streamed([[90, 1100], [400, 1300]])
        tryVerify(() => launcher().torn && morph().settled && morph().position === 1, 2500)
        let most = 0
        const note = () => { most = Math.max(most, look().y); }
        send("move", 430, 1700)
        const held = look().y
        send("up", 430, 1705)
        fuzzyCompare(look().y, held, 0.01)
        launcher().slide.positionChanged.connect(note)
        rest()
        launcher().slide.positionChanged.disconnect(note)
        verify(most < held + 60, "thrown to " + most)
        fuzzyCompare(look().y, homeY, 0.01)
    }
}
