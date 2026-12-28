// the real LoginKeyboard.qml, by touch, offscreen:
//   QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software <qtdeclarative>/bin/qmltestrunner -input tst_keyboard.qml

import QtQuick
import QtTest
import "../.." as UI

Rectangle {
    id: stage

    property string text: ""

    width: 1920
    height: 700
    color: "black"

    TextInput { id: field; focus: true }

    UI.LoginKeyboard {
        id: keyboard
        width: 1050
        height: 320
        canSubmit: true
        onTyped: value => stage.text += value
    }

    SignalSpy { id: typed; target: keyboard; signalName: "typed" }
    SignalSpy { id: backspace; target: keyboard; signalName: "backspace" }
    SignalSpy { id: submit; target: keyboard; signalName: "submit" }

    TestCase {
        name: "LoginKeyboard"
        when: windowShown

        readonly property var sizes: [
            { tag: "landscape", w: 1050, h: 320 },
            { tag: "desktop", w: 1920, h: 420 },
            { tag: "portrait", w: 700, h: 360 },
            { tag: "narrow", w: 420, h: 300 }
        ]

        function init() {
            keyboard.visible = true;
            keyboard.enabled = true;
            keyboard.canSubmit = true;
            size(1050, 320);
            keyboard.reset();
            stage.text = "";
            typed.clear();
            backspace.clear();
            submit.clear();
            field.forceActiveFocus();
        }

        function size(w, h) {
            keyboard.width = w;
            keyboard.height = h;
            waitForRendering(keyboard, 200);
        }

        // every key showing
        function keys() {
            const out = [];
            const walk = item => {
                if (item.visible && item.objectName.startsWith("key-")) out.push(item);
                for (const child of item.children) walk(child);
            };
            walk(keyboard);
            return out;
        }

        function key(name) {
            const found = keys().find(k => k.objectName === "key-" + name);
            verify(found, "no key " + name);
            return found;
        }

        function tap(name) {
            const k = key(name);
            const t = touchEvent(k);
            t.press(0, k).commit();
            t.release(0, k).commit();
        }

        function test_ascii_data() { return sizes; }
        function test_ascii(data) {
            size(data.w, data.h);
            const seen = new Set();
            const layers = keys().some(k => k.kind === "layer") ? 2 : 1;
            for (let layer = 0; layer < layers; layer++) {
                if (layer) tap("layer");
                for (const shifted of [false, true]) {
                    if (shifted && !keys().some(k => k.kind === "shift")) continue;
                    for (const name of keys().filter(k => k.types).map(k => k.objectName.slice(4))) {
                        if (shifted) tap("shift");
                        const shown = key(name).label;
                        stage.text = "";
                        tap(name);
                        compare(stage.text.length, 1);
                        if (name !== "space") compare(stage.text, shown, "types what it shows");
                        seen.add(stage.text);
                    }
                }
            }
            const missing = [];
            for (let c = 32; c < 127; c++) if (!seen.has(String.fromCharCode(c))) missing.push(String.fromCharCode(c));
            compare(missing.join(""), "");
            compare(seen.size, 95);
        }

        function test_geometry_data() { return sizes; }
        function test_geometry(data) {
            size(data.w, data.h);
            for (const layer of ["letters", "symbols"]) {
                if (layer === "symbols") {
                    if (!keys().some(k => k.kind === "layer")) return;
                    tap("layer");
                }
                const boxes = keys().map(k => ({ name: k.objectName, r: k.mapToItem(keyboard, 0, 0, k.width, k.height) }));
                for (const { name, r } of boxes) {
                    verify(r.x >= 0 && r.y >= 0 && r.x + r.width <= data.w && r.y + r.height <= data.h, name + " is inside");
                    if (data.tag !== "narrow") verify(r.width >= 44 && r.height >= 44, name + " fits a thumb");
                }
                for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++) {
                    const a = boxes[i].r, b = boxes[j].r;
                    verify(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
                        boxes[i].name + " overlaps " + boxes[j].name);
                }
            }
        }

        function test_shift_lasts_one_character() {
            tap("shift");
            verify(keyboard.shift);
            tap("a"); tap("a"); tap("shift"); tap("1"); tap("1");
            compare(stage.text, "Aa!1");
            tap("shift"); tap("shift");
            verify(!keyboard.shift);
        }

        function test_shift_held_under_another_finger() {
            const shift = key("shift"), a = key("a");
            const t = touchEvent(shift);
            t.press(0, shift).commit();
            for (let i = 0; i < 2; i++) {
                t.stationary(0).press(1, a).commit();
                t.stationary(0).release(1, a).commit();
            }
            t.release(0, shift).commit();
            tap("a");
            compare(stage.text, "AAa");
        }

        function test_caps_locks_letters_only() {
            tap("caps");
            tap("a"); tap("1"); tap("shift"); tap("a"); tap("a");
            compare(stage.text, "A1aA");
            tap("caps"); tap("a");
            compare(stage.text, "A1aAa");
        }

        function test_overlapping_thumbs_keep_their_order() {
            const a = key("a"), l = key("l");
            const t = touchEvent(a);
            t.press(0, a).commit();
            t.stationary(0).press(1, l).commit();
            t.release(0, a).stationary(1).commit();
            t.release(1, l).commit();
            compare(stage.text, "al");
            compare(a.fingers, 0);
            compare(l.fingers, 0);
        }

        function test_only_a_held_backspace_repeats() {
            tap("backspace");
            compare(backspace.count, 1);
            wait(600);
            compare(backspace.count, 1);

            const k = key("backspace"), t = touchEvent(k);
            t.press(0, k).commit();
            compare(backspace.count, 2);
            tryVerify(() => backspace.count >= 5, 2000);
            t.release(0, k).commit();
            const count = backspace.count;
            wait(250);
            compare(backspace.count, count);

            const a = key("a"), held = touchEvent(a);
            held.press(0, a).commit();
            wait(600);
            held.release(0, a).commit();
            compare(typed.count, 1);
        }

        function test_backspace_stops_when_taken_away_data() {
            return [{ tag: "disabled", prop: "enabled" }, { tag: "hidden", prop: "visible" }];
        }
        function test_backspace_stops_when_taken_away(data) {
            const k = key("backspace"), t = touchEvent(k);
            t.press(0, k).commit();
            tryVerify(() => backspace.count >= 2, 2000);
            keyboard[data.prop] = false;
            const count = backspace.count;
            wait(250);
            compare(backspace.count, count);
            compare(k.fingers, 0);
            keyboard[data.prop] = true;
            t.release(0, k).commit();
            wait(100);
            compare(backspace.count, count);
        }

        function test_submit() {
            const k = key("submit"), t = touchEvent(k);
            t.press(0, k).commit();
            compare(submit.count, 0);
            t.release(0, k).commit();
            compare(submit.count, 1);
            t.press(0, k).commit();
            t.move(0, k, k.width / 2, -60).commit();
            t.release(0, k, k.width / 2, -60).commit();
            compare(submit.count, 1, "sliding off cancels");
            keyboard.canSubmit = false;
            tap("submit");
            compare(submit.count, 1);
            compare(typed.count, 0);
        }

        function test_submit_needs_permission_from_press_to_release() {
            const k = key("submit"), a = key("a");
            const t = touchEvent(k);
            keyboard.canSubmit = false;
            t.press(0, k).commit();
            t.stationary(0).press(1, a).commit();
            keyboard.canSubmit = true; // the first character arrived
            t.stationary(0).release(1, a).commit();
            t.release(0, k).commit();
            compare(submit.count, 0, "not allowed at press");

            t.press(0, k).commit();
            keyboard.canSubmit = false;
            t.release(0, k).commit();
            compare(submit.count, 0, "not allowed at release");

            keyboard.canSubmit = true;
            t.press(0, k).commit();
            keyboard.canSubmit = false;
            keyboard.canSubmit = true;
            t.release(0, k).commit();
            compare(submit.count, 0, "not allowed in between");

            tap("submit");
            compare(submit.count, 1);
        }

        function test_submit_is_canceled_when_taken_away_data() {
            return [{ tag: "disabled", prop: "enabled" }, { tag: "hidden", prop: "visible" }];
        }
        function test_submit_is_canceled_when_taken_away(data) {
            const k = key("submit"), t = touchEvent(k);
            t.press(0, k).commit();
            keyboard[data.prop] = false;
            keyboard[data.prop] = true;
            t.release(0, k).commit();
            compare(submit.count, 0);
            compare(k.fingers, 0);
            tap("submit");
            compare(submit.count, 1);
        }

        function test_a_canceled_shift_does_not_stick() {
            const shift = key("shift"), t = touchEvent(shift);
            t.press(0, shift).commit();
            verify(keyboard.shift);
            keyboard.enabled = false;
            keyboard.enabled = true;
            verify(!keyboard.shift);
            t.release(0, shift).commit();
            tap("a");
            compare(stage.text, "a");
        }

        function test_either_shift_can_lift_first_data() {
            return [{ tag: "left", first: 0 }, { tag: "right", first: 1 }];
        }
        function test_either_shift_can_lift_first(data) {
            const shifts = keys().filter(k => k.kind === "shift"), a = key("a");
            compare(shifts.length, 2);
            const first = data.first, last = 1 - first;
            const t = touchEvent(a);
            t.press(0, shifts[0]).commit();
            t.stationary(0).press(1, shifts[1]).commit();
            t.stationary(0).stationary(1).press(2, a).commit();
            t.stationary(0).stationary(1).release(2, a).commit();
            t.release(first, shifts[first]).stationary(last).commit();
            for (let i = 0; i < 2; i++) {
                t.stationary(last).press(2, a).commit();
                t.stationary(last).release(2, a).commit();
            }
            t.release(last, shifts[last]).commit();
            tap("a");
            compare(stage.text, "AAAa");
        }

        function test_widening_leaves_the_symbols() {
            size(700, 360);
            tap("caps"); tap("layer");
            size(1050, 320);
            verify(!keyboard.symbols);
            verify(keyboard.caps, "caps has a key in both");
            tap("1"); tap("a");
            compare(stage.text, "1A");
        }

        function test_resizing_drops_a_held_shift() {
            const shift = key("shift"), t = touchEvent(stage);
            const at = shift.mapToItem(stage, 20, 20);
            t.press(0, stage, at.x, at.y).commit();
            verify(keyboard.shift);
            size(700, 360);
            verify(!keyboard.shift);
            t.release(0, stage, at.x, at.y).commit();
            tap("a"); tap("shift"); tap("a"); tap("a");
            compare(stage.text, "aAa");
        }

        function test_accessible_press() {
            const press = name => key(name).Accessible.pressAction();
            press("a"); press("shift"); press("a"); press("caps"); press("a"); press("space");
            compare(stage.text, "aAA ");
            press("backspace");
            wait(500);
            compare(backspace.count, 1, "does not repeat");
            press("submit");
            compare(submit.count, 1);
            keyboard.canSubmit = false;
            press("submit");
            compare(submit.count, 1);
            keyboard.canSubmit = true;

            const all = keys();
            for (const prop of ["enabled", "visible"]) {
                keyboard[prop] = false;
                typed.clear(); backspace.clear(); submit.clear();
                const caps = keyboard.caps;
                for (const k of all) k.Accessible.pressAction();
                compare(typed.count + backspace.count + submit.count, 0, prop);
                compare(keyboard.caps, caps);
                verify(!keyboard.shift);
                keyboard[prop] = true;
            }

            size(700, 360);
            const q = key("q");
            press("layer");
            verify(keyboard.symbols);
            q.Accessible.pressAction();
            compare(typed.count, 0, "on the hidden layer");
        }

        function test_focus_stays_in_the_field() {
            for (const k of keys()) {
                mouseClick(k);
                verify(field.activeFocus, k.objectName + " by mouse");
            }
            keyboard.reset();
            for (const name of ["a", "shift", "caps", "backspace", "space", "submit"]) {
                tap(name);
                verify(field.activeFocus, name + " by touch");
            }
            keyClick(Qt.Key_Tab);
            for (const k of keys()) verify(!k.activeFocus);
        }

        function test_hiding_clears_modifiers() {
            size(700, 360);
            tap("caps"); tap("layer");
            verify(keyboard.caps && keyboard.symbols);
            keyboard.visible = false;
            verify(!keyboard.shift && !keyboard.caps && !keyboard.symbols);
        }

        function test_both_backspaces_have_their_icon() {
            size(700, 360);
            wait(200); // long enough for the hidden one to have painted
            for (const layer of ["letters", "symbols"]) {
                if (layer === "symbols") tap("layer");
                const k = key("backspace");
                tryVerify(() => {
                    const image = grabImage(k);
                    for (let x = 0; x < k.width; x++) if (image.red(x, Math.round(k.height / 2)) > 150) return true;
                    return false;
                }, 1000, layer);
            }
        }

        function test_a_quick_tap_shows_and_springs_back() {
            const k = key("g");
            let most = 0, least = 0;
            const watch = () => {
                most = Math.max(most, k.depth);
                least = Math.min(least, k.depth);
            };
            k.depthChanged.connect(watch);
            tap("g");
            tryVerify(() => least < -0.02, 2000, "overshoots");
            tryVerify(() => k.depth === 0, 3000, "settles");
            k.depthChanged.disconnect(watch);
            compare(most, 1);
        }
    }
}
