// LoginKeyboard.qml
// on-screen keyboard for a password field: printable ASCII, backspace, submit.
// it only emits signals. it keeps no text, shows no preview, logs nothing and
// never takes keyboard focus, so the field it types into keeps its own.
//
// QtQuick only, with its own colours: design/Tokens.qml imports Quickshell,
// which the tests and a bare greeter don't have.
//
// Float keeps ten columns together. Split leaves an empty strip between the
// two thumb groups; even the row-end hit targets stop at the seam.
//
// two thumbs on opposite halves pull them apart to split, or push them
// together to float. a tap and a pull start the same, so what a key does waits
// for the first finger to lift; then everything down happens in the order it
// landed, and until all fingers are up, new ones act on touch-down. a pull does
// nothing else: no key acts, and shift, caps and the layer go back.
// submit must be allowed from touch-down to release, and sliding off cancels
// it: a thumb resting on it while the other types the first character must not
// log in.
//
// @prop canSubmit - submit is lit and works
// @prop submitText - submit's label
// @prop fontFamily
// @prop shift, caps, symbols - read-only: next character shifted, letters
//   locked upper-case, compact punctuation layer showing
// @prop split - where the halves rest; a pull sets it
// @prop separation - read-only: 0 floating to 1 split, live under the thumbs
// @signal typed(value) - one printable ASCII character
// @signal backspace() - on release, or repeating while held
// @signal submit()
// @fn reset() - drop every touch; clear shift, caps and the layer. hiding the keyboard does too

import QtQuick

Item {
    id: root

    property bool canSubmit: false
    property string submitText: "Log in"
    property string fontFamily: "SF Pro"
    property bool split: false
    readonly property alias separation: input.separation
    readonly property real travel: Math.max(0, width - layout.unit * 10) / 2
    property real floatX: 0
    readonly property real centerOffset: Math.max(-travel, Math.min(travel, floatX)) * (1 - separation)
    readonly property real boardWidth: board.width
    readonly property real boardHeight: board.height
    onSplitChanged: {
        input.cancel();
        input.settle();
    }
    onWidthChanged: input.cancel()
    onHeightChanged: input.cancel()

    readonly property alias shift: mods.shift
    readonly property alias caps: mods.caps
    readonly property alias symbols: mods.symbols

    signal typed(string value)
    signal backspace
    signal submit

    function reset(): void {
        input.cancel();
        mods.shift = false;
        mods.caps = false;
        mods.symbols = false;
    }

    implicitWidth: 1050
    implicitHeight: 320
    activeFocusOnTab: false
    opacity: enabled ? 1 : 0.45
    onVisibleChanged: if (!visible) reset()

    Behavior on opacity { NumberAnimation { duration: 140 } }

    QtObject {
        id: mods

        property bool shift: false
        property bool caps: false
        property bool symbols: false

        // shift works both ways: tapped, it lasts one character; held under
        // another finger, it lasts until the finger lifts.
        // with two shift keys, until the last one does.
        property var holders: []
        property bool shiftSpent: false

        function shiftDown(touch: var): void {
            if (holders.length === 0) shiftSpent = shift;
            holders = holders.concat(touch);
            shift = true;
        }

        function shiftUp(touch: var): void {
            holders = holders.filter(t => t !== touch);
            if (holders.length === 0 && shiftSpent) shift = false;
        }

        // a character landed.
        function spend(): void {
            if (holders.length > 0) shiftSpent = true;
            else shift = false;
        }
    }

    QtObject {
        id: layout

        readonly property real unit: Math.min(root.width / 12, root.height / 5 * 1.28)
        readonly property real row: Math.min(root.height / 5, unit * 1.2)
        readonly property real gutter: root.travel * 2 * root.separation
        readonly property real gap: Math.max(4, Math.round(Math.min(unit, row) * 0.12))
        readonly property real text: Math.round(Math.min(unit * 0.36, (row - gap) * 0.42))

        // Keep delegates alive while the gap opens under the fingers.
        function keys() {
            const out = [];
            const shifted = { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")",
                "-": "_", "=": "+", "[": "{", "]": "}", "\\": "|", ";": ":", "'": "\"", "`": "~", ",": "<", ".": ">", "/": "?" };
            const key = (kind, w) => ({ kind: kind, w: w, lo: "", hi: "" });
            const chars = (text, w) => text.split("").map(c => /[a-z]/.test(c)
                ? { kind: "letter", w: w, lo: c, hi: c.toUpperCase() }
                : { kind: "char", w: w, lo: c, hi: shifted[c] || c });
            const signs = (text, w) => text.split("").map(c => ({ kind: "char", w: w, lo: c, hi: c }));
            // layer: "" on both, else "letters" or "symbols"
            const add = (row, layer, keys, right = false) => {
                let x = right ? 5 : 0;
                for (const k of keys) {
                    out.push(Object.assign({ row, layer, x, right }, k));
                    x += k.w;
                }
            };
            const halves = (row, layer, left, right) => {
                add(row, layer, left);
                add(row, layer, right, true);
            };
            halves(0, "", chars("12345", 1), chars("67890", 1));
            halves(1, "letters", chars("qwert", 1), chars("yuiop", 1));
            halves(2, "letters", chars("asdfg", 1), chars("hjkl", 1.25));
            halves(3, "letters", [key("shift", 1), ...chars("zxcv", 1)],
                [...chars("bnm", 1), key("shift", 1), key("backspace", 1)]);
            halves(1, "symbols", signs("-_=+[", 1), signs("]{}\\|", 1));
            halves(2, "symbols", signs(";:'\"", 1.25), signs("`~/", 5 / 3));
            halves(3, "symbols", signs(",.?", 5 / 3), [...signs("<>", 1.75), key("backspace", 1.5)]);
            halves(4, "", [key("layer", 1.25), key("caps", 1.25), key("space", 2.5)],
                [key("space", 2.5), key("submit", 2.5)]);
            return out;
        }
    }

    Item {
        id: board

        anchors.centerIn: parent
        anchors.horizontalCenterOffset: root.centerOffset
        width: Math.round(layout.unit * 10 + layout.gutter)
        height: Math.round(layout.row * 5)

        Repeater {
            model: 2
            delegate: Rectangle {
                required property int index
                readonly property real padding: layout.gap
                width: (index === 0 && layout.gutter < 2 * padding ? board.width : 5 * layout.unit) + padding * 2
                visible: index === 0 || layout.gutter >= 2 * padding
                height: board.height + padding * 2
                x: index === 0 ? -padding : board.width - width + padding
                y: -padding
                radius: layout.row * 0.44
                color: "#141414"
                border.color: "#333333"
            }
        }

        Repeater {
            id: keyRepeater
            model: layout.keys()
            delegate: Key {}
        }
    }

    // one area for all fingers: a key's own would move with the half being pulled.
    // not a MouseArea: Qt turns only the first finger into a mouse.
    MultiPointTouchArea {
        id: input

        property real separation: 0

        // fingers on keys, in landing order: { id, key, x0, x, value, pending }
        property var touches: []
        // nothing has happened since the first one landed, so they can still
        // turn into a pull, and the modifiers go back to `before`.
        property bool fresh: true
        property var before: null
        readonly property bool undecided: fresh && touches.length === 2

        property bool pulling: false
        property real grabbedApart: 0
        property real grabbedSeparation: 0
        // where letting go leads. turning back by `turn` from the furthest
        // point flips it, so a short pull splits and a change of mind counts.
        property bool goal: false
        property real furthest: 0
        readonly property real turn: 0.2

        function keyAt(x: real, y: real): var {
            const p = mapToItem(board, x, y), item = board.childAt(p.x, p.y);
            return item && item.modelData ? item : null;
        }

        function press(id: int, key: var, x: real): void {
            if (pulling) return cancel();
            if (!key) return;
            // A long delete already changed the draft. Stop it before another
            // thumb can type or turn the held delete into a two-key chord.
            if (!fresh && touches.some(t => t.key.kind === "backspace")) return cancel();
            if (touches.length === 0) {
                fresh = true;
                before = { shift: mods.shift, caps: mods.caps, symbols: mods.symbols };
            }
            const touch = { id, key, x0: x, x, value: key.value, pending: key.types || key.kind === "backspace" };
            touches = touches.concat(touch);
            key.fingers++;
            if (key.types) mods.spend();
            else if (key.kind === "shift") mods.shiftDown(touch);
            else if (key.kind === "caps") mods.caps = !mods.caps;
            else if (key.kind === "submit" && key.fingers === 1) key.armed = key.allowed;
            else if (key.kind === "layer") {
                mods.shift = false;
                mods.symbols = !mods.symbols;
            }
            const pair = touches.length === 2 && touches[0].key.modelData.right !== key.modelData.right;
            if (!fresh || touches.length > 1 && !pair) commit();
        }

        function commit(): void {
            fresh = false;
            for (const touch of touches) {
                if (!touch.pending) continue;
                touch.pending = false;
                if (touch.key.types) root.typed(touch.value);
                else root.backspace();
            }
        }

        function lift(id: int, x: real, y: real): void {
            const touch = touches.find(t => t.id === id);
            if (!touch) return;
            if (pulling) return release();
            commit();
            // typing can lock the keyboard, which drops the touches.
            if (!touches.includes(touch)) return;
            touches = touches.filter(t => t !== touch);
            const key = touch.key;
            key.fingers--;
            if (key.kind === "shift") mods.shiftUp(touch);
            if (key.fingers > 0) return;
            const submits = key.armed && key.contains(mapToItem(key, x, y));
            key.armed = false;
            if (submits) root.submit();
        }

        // how far right of the left thumb the right one is.
        function apart(at: string): real {
            const [a, b] = touches;
            return b.key.modelData.right ? b[at] - a[at] : a[at] - b[at];
        }

        function move(points: var): void {
            for (const p of points) {
                const touch = touches.find(t => t.id === p.pointId);
                if (!touch) continue;
                touch.x = p.x;
                // The other thumb may have landed just outside a key.
                if (touches.length === 1 && touch.key.kind !== "shift"
                    && Math.abs(p.x - touch.x0) > layout.unit / 2) return cancel();
            }
            if (!undecided) return;
            const now = apart("x");
            if (!pulling) {
                // enough that thumbs rolling as they type don't count. the
                // wrong way does: it isn't typing either.
                const from = apart("x0"), slop = layout.unit * 0.5;
                if (Math.abs(now - from) < slop) return;
                const pair = touches;
                drop();
                touches = pair;
                snap.stop();
                pulling = true;
                grabbedApart = from + (now > from ? slop : -slop);
                grabbedSeparation = furthest = separation;
                goal = root.split;
            }
            const pulled = (now - grabbedApart) / Math.max(1, root.travel * 2);
            separation = Math.max(0, Math.min(1, grabbedSeparation + pulled));
            furthest = goal ? Math.max(furthest, separation) : Math.min(furthest, separation);
            if (Math.abs(separation - furthest) >= turn) {
                goal = !goal;
                furthest = separation;
            }
        }

        function release(): void {
            const to = goal;
            cancel();
            root.split = to;
        }

        // forgets the fingers: whatever they do next is ignored.
        function drop(): void {
            for (const touch of touches) {
                touch.pending = false;
                touch.key.fingers = 0;
                touch.key.armed = false;
            }
            if (fresh) {
                mods.shift = before.shift;
                mods.caps = before.caps;
                mods.symbols = before.symbols;
            } else if (mods.holders.length > 0) mods.shift = false;
            mods.holders = [];
            touches = [];
        }

        function cancel(): void {
            if (touches.length === 0) return;
            drop();
            if (!pulling) return;
            pulling = false;
            settle();
        }

        function settle(): void {
            snap.to = root.split ? 1 : 0;
            snap.restart();
        }

        anchors.fill: parent
        maximumTouchPoints: 10
        // off the keys, touches go to whatever is behind.
        containmentMask: QtObject {
            function contains(point: point): bool {
                return input.pulling || input.keyAt(point.x, point.y) !== null;
            }
        }
        onPressed: points => points.forEach(p => press(p.pointId, keyAt(p.x, p.y), p.x))
        onUpdated: points => move(points)
        onReleased: points => {
            // both can lift at once: all of them have to be where they ended.
            move(points);
            points.forEach(p => lift(p.pointId, p.x, p.y));
        }
        onCanceled: cancel()

        NumberAnimation { id: snap; target: input; property: "separation"; duration: 240; easing.type: Easing.OutCubic }
    }

    component Key: Item {
        id: key

        required property int index
        required property var modelData
        readonly property string kind: modelData.kind
        readonly property bool types: kind === "letter" || kind === "char" || kind === "space"
        readonly property string value: {
            if (kind === "space") return " ";
            if (kind === "letter") return mods.shift !== mods.caps ? modelData.hi : modelData.lo;
            return mods.shift || mods.symbols ? modelData.hi : modelData.lo;
        }
        readonly property bool lit: kind === "submit" ? root.canSubmit
            : kind === "shift" ? mods.shift
            : kind === "caps" ? mods.caps
            : kind === "layer" && mods.symbols
        readonly property string label: {
            switch (kind) {
            case "space": return "space";
            case "layer": return mods.symbols ? "abc" : "#+=";
            case "submit": return root.submitText;
            case "shift": case "caps": case "backspace": return "";
            }
            return value;
        }
        readonly property color ink: lit ? "#0A0A0A" : types && kind !== "space" ? "#F5F5F5" : kind === "submit" ? "#6E6E6E" : "#B8B8B8"

        // fingers on it, and how far in it is: 1 pressed, 0 at rest, past
        // either while it bounces.
        property int fingers: 0
        property real depth: 0
        readonly property real glow: Math.max(0, Math.min(rim.pressure, 1))

        // submit was allowed when the finger landed, and ever since.
        property bool armed: false
        readonly property bool allowed: root.canSubmit && enabled && visible
        onAllowedChanged: if (!allowed) armed = false

        objectName: "key-" + (modelData.lo || kind)
        visible: modelData.layer === "" || modelData.layer === (mods.symbols ? "symbols" : "letters")
        readonly property real offset: modelData.right ? layout.gutter : 0
        x: Math.round(modelData.x * layout.unit + offset)
        y: Math.round(modelData.row * layout.row)
        width: Math.round((modelData.x + modelData.w) * layout.unit + offset) - x
        height: Math.round((modelData.row + 1) * layout.row) - y

        onFingersChanged: {
            if (fingers > 0) {
                out.stop();
                back.stop();
                into.start();
            } else {
                into.stop();
                out.start();
            }
        }

        NumberAnimation { id: into; target: key; property: "depth"; to: 1; duration: 50; easing.type: Easing.OutCubic }
        // finishes going in first, so the quickest tap still shows. not one
        // SequentialAnimation: the spring would start from the depth at
        // release, near 0 on a quick tap, and not bounce.
        NumberAnimation { id: out; target: key; property: "depth"; to: 1; duration: 40; onFinished: back.start() }
        SpringAnimation { id: back; target: key; property: "depth"; to: 0; spring: 5; damping: 0.24; epsilon: 0.004 }

        Timer {
            property bool again: false
            interval: again ? 65 : 420
            repeat: true
            // two thumbs resting before a pull must not delete.
            running: key.kind === "backspace" && key.fingers > 0 && !input.undecided
            onRunningChanged: if (!running) again = false
            onTriggered: {
                again = true;
                if (input.fresh) input.commit();
                else root.backspace();
            }
        }

        // the rim is a gradient showing 1px around the face: light catches the
        // top edge and, fainter, the bottom one, like the wake target's.
        Rectangle {
            id: rim

            x: layout.gap / 2
            y: layout.gap / 2
            // One face when joined, but keep both touch targets for the spread.
            readonly property bool joined: key.kind === "space" && layout.gutter < 1
            visible: !joined || !key.modelData.right
            width: (joined ? 5 * layout.unit : key.width) - layout.gap
            height: key.height - layout.gap
            radius: Math.min(width, height) * 0.27
            // the same few pixels on every key: a share of its width would
            // make the space bar lurch.
            readonly property real pressure: joined ? Math.max(key.depth, keyRepeater.itemAt(key.index + 1)?.depth ?? 0) : key.depth
            scale: 1 - pressure * Math.min(0.07, 7 / width)
            gradient: Gradient {
                GradientStop { position: 0; color: key.lit ? "#FFFFFF" : Qt.lighter(key.types ? "#858585" : "#505050", 1 + key.glow * 0.7) }
                GradientStop { position: 0.45; color: key.lit ? "#D8D8D8" : key.types ? "#303030" : "#242424" }
                GradientStop { position: 1; color: key.lit ? "#C4C4C4" : key.types ? "#484848" : "#323232" }
            }

            Rectangle {
                anchors.fill: parent
                anchors.margins: 1
                radius: parent.radius - 1
                gradient: Gradient {
                    GradientStop { position: 0; color: key.lit ? "#F7F7F7" : key.types ? "#2C2C2C" : "#151515" }
                    GradientStop { position: 1; color: key.lit ? "#DADADA" : key.types ? "#181818" : "#0D0D0D" }
                }

                Rectangle {
                    anchors.fill: parent
                    radius: parent.radius
                    color: key.lit ? "#000000" : "#FFFFFF"
                    opacity: key.glow * 0.2
                }
            }

            Text {
                anchors.centerIn: parent
                visible: text !== ""
                width: parent.width - 6
                horizontalAlignment: Text.AlignHCenter
                fontSizeMode: Text.HorizontalFit
                minimumPixelSize: 10
                text: key.label
                textFormat: Text.PlainText
                color: key.ink
                font.family: root.fontFamily
                font.pixelSize: key.types && key.kind !== "space" ? layout.text : Math.round(layout.text * 0.76)
                font.weight: key.kind === "submit" ? Font.DemiBold : Font.Medium
            }

            // what shift would type instead.
            Text {
                anchors { right: parent.right; top: parent.top; rightMargin: parent.radius * 0.7; topMargin: parent.radius * 0.35 }
                visible: key.kind === "char" && key.modelData.hi !== key.modelData.lo && !mods.symbols
                text: mods.shift ? key.modelData.lo : key.modelData.hi
                textFormat: Text.PlainText
                color: "#9A9A9A"
                font.family: root.fontFamily
                font.pixelSize: Math.max(11, Math.round(layout.text * 0.6))
                font.weight: Font.Medium
            }

            Canvas {
                anchors.centerIn: parent
                width: Math.round(layout.text * 1.25)
                height: width
                visible: key.kind === "shift" || key.kind === "caps" || key.kind === "backspace"
                onVisibleChanged: if (visible) requestPaint()

                property color ink: key.ink
                onInkChanged: requestPaint()
                onPaint: {
                    const c = getContext("2d");
                    c.reset();
                    c.scale(width / 24, height / 24);
                    c.strokeStyle = ink;
                    c.fillStyle = ink;
                    c.lineWidth = 1.9;
                    c.lineJoin = "round";
                    c.lineCap = "round";
                    const line = points => points.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]));
                    c.beginPath();
                    if (key.kind === "backspace") {
                        line([[8, 5], [22, 5], [22, 19], [8, 19], [2, 12]]);
                        c.closePath();
                        line([[12, 9.2], [17.6, 14.8]]);
                        line([[17.6, 9.2], [12, 14.8]]);
                    } else {
                        const foot = key.kind === "caps" ? 15.5 : 20;
                        line([[12, 3], [21, 12], [16, 12], [16, foot], [8, foot], [8, 12], [3, 12]]);
                        c.closePath();
                        if (key.lit) c.fill();
                        if (key.kind === "caps") line([[8, 20.5], [16, 20.5]]);
                    }
                    c.stroke();
                }
            }
        }

        Accessible.role: Accessible.Button
        Accessible.name: label !== "" ? label : kind
        Accessible.focusable: false
        Accessible.onPressAction: {
            if (!enabled || !visible) return;
            const p = mapToItem(input, width / 2, height / 2);
            input.press(-1, key, p.x);
            input.lift(-1, p.x, p.y);
        }
    }
}
