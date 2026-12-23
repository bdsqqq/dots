// the detail card's header buttons (media's previous, play, next) under a
// press, over the real view model (verticals/Logic.js). run by ./run.ts.
import QtQuick
import QtTest
import "controls" as Controls
import "verticals/Logic.js" as Logic

Item {
    id: scene
    width: 400
    height: 600

    QtObject {
        id: registry
        property var book: Logic.emptyBook
        property int generation: 0
        property var avail: ({ status: "loading" })
        property var sent: []
        function show(players) { avail = Logic.adoptIn("media", { players: players, chosen: null }, ++generation) }
        function detail(id, note, seen, scope) { return Logic.detailOf(book, id, avail, note, seen, scope) }
        function hold(id, key, on) {}
        function failureFor(id) { return null }
        function status(id) { return "{}" }
        function invoke(id, op, input) {
            const r = Logic.invokeIn(book, id, op, input, avail, 0)
            if (r.dispatch) sent = sent.concat([op + " " + r.dispatch.target.gen])
            return r.start
        }
        function detailRun(state, action, choice, result, prior) { return Logic.detailRun(state, action, choice, result, prior) }
    }

    Controls.DetailCard {
        id: card
        width: 360
        registry: registry
        vertical: "media"
    }

    function all(item, name, out) {
        for (let i = 0; i < item.children.length; i++) {
            const c = item.children[i]
            if (c[name] !== undefined && c.visible) out.push(c)
            all(c, name, out)
        }
        return out
    }

    TestCase {
        name: "header buttons"
        when: windowShown
        function player(gen, over) {
            return Object.assign({ gen: gen, name: "org.mpris.MediaPlayer2.p" + gen, identity: "Player " + gen, title: "Song " + gen, artist: "Artist",
                status: "playing", canPlay: true, canPause: true, canGoNext: true, canGoPrevious: true, track: 1, restarts: 0, seat: gen, started: gen, changed: gen }, over)
        }
        function buttons() { return scene.all(card, "act", []) }
        function init() {
            registry.show([player(1, {})])
            registry.sent = []
            card.note = null
            // rebuilt buttons are placed on the next frame.
            wait(20)
        }

        function test_buttons_and_no_switch() {
            compare(buttons().map(b => b.Accessible.name), ["Previous track", "Pause", "Next track"])
            compare(scene.all(card, "endPress", []).length, 0)
            for (const b of buttons()) { compare([b.width, b.height], [44, 44]); mouseClick(b) }
            compare(registry.sent, ["previous 1", "setPlaying 1", "next 1"])
        }
        // another player starts under the finger: neither one is told.
        function test_a_press_is_for_the_player_it_began_on() {
            for (let i = 0; i < 3; i++) {
                registry.show([player(1, {})])
                registry.sent = []
                mousePress(buttons()[i])
                registry.show([player(1, {}), player(2, {})])
                wait(20)
                mouseRelease(buttons()[i])
                compare(registry.sent, [])
                mouseClick(buttons()[i])
                compare(registry.sent.length, 1)
                verify(registry.sent[0].endsWith(" 2"))
            }
        }
        // a press that began on play doesn't become pause, or the reverse.
        function test_a_press_keeps_what_it_was_for() {
            mousePress(buttons()[1])
            registry.show([player(1, { status: "paused" })])
            wait(20)
            mouseRelease(buttons()[1])
            compare(registry.sent, [])
        }
        function test_unavailable_is_dimmed_and_inert() {
            registry.show([player(1, { canGoPrevious: false })])
            compare(buttons().map(b => b.opacity < 1), [true, false, false])
            mouseClick(buttons()[0])
            compare(registry.sent, [])
        }
        function test_nothing_playing_has_no_buttons() {
            registry.show([])
            compare(buttons().length, 0)
            compare(scene.all(card, "endPress", []).length, 0)
        }
        function test_long_and_right_to_left_titles_keep_one_line() {
            const h = card.implicitHeight
            for (const title of ["Introduction to Distributed Systems, Lecture 12: ".repeat(4), "نسم علينا الهوى من مفرق الوادي ".repeat(6)]) {
                registry.show([player(1, { title: title, artist: title, identity: title })])
                wait(20)
                compare(card.implicitHeight, h)
                compare(card.width, 360)
                for (const b of buttons()) verify(b.mapToItem(card, 44, 0).x <= 360 + 8)
            }
        }
    }
}
