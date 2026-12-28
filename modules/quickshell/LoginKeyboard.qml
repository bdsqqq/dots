// LoginKeyboard.qml
// on-screen keyboard for a password field: printable ASCII, backspace, submit.
// it only emits signals. it keeps no text, shows no preview, logs nothing and
// never takes keyboard focus, so the field it types into keeps its own.
//
// QtQuick only, with its own colours: design/Tokens.qml imports Quickshell,
// which the tests and a bare greeter don't have.
//
// wide enough, it is a US layout where shift reaches every symbol. narrower
// than `compactBelow`, keys would be too thin for a thumb, so punctuation moves
// to a second layer.
//
// keys type on touch-down: two thumbs overlap, and this keeps their order.
// submit waits for the release, so sliding off cancels it. it must be allowed
// from touch-down to release: a thumb resting on it while the other types the
// first character must not log in.
//
// @prop canSubmit - submit is lit and works
// @prop submitText - submit's label
// @prop fontFamily
// @prop shift, caps, symbols - read-only: next character shifted, letters
//   locked upper-case, compact punctuation layer showing
// @signal typed(value) - one printable ASCII character
// @signal backspace() - on touch-down, then repeating while held
// @signal submit()
// @fn reset() - clear shift, caps and the layer. hiding the keyboard does too

import QtQuick

Item {
    id: root

    property bool canSubmit: false
    property string submitText: "Log in"
    property string fontFamily: "SF Pro"
    property real compactBelow: 800

    readonly property alias shift: mods.shift
    readonly property alias caps: mods.caps
    readonly property alias symbols: mods.symbols

    signal typed(string value)
    signal backspace
    signal submit

    function reset(): void {
        mods.shift = false;
        mods.holders = [];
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

        function shiftDown(key: Item): void {
            if (holders.length === 0) shiftSpent = shift;
            holders = holders.concat(key);
            shift = true;
        }

        // canceled: the touch was taken away, so it isn't a tap either.
        function shiftUp(key: Item, canceled: bool): void {
            if (!holders.includes(key)) return;
            holders = holders.filter(k => k !== key);
            if (holders.length === 0 && (shiftSpent || canceled)) shift = false;
        }

        function type(value) {
            root.typed(value);
            if (holders.length > 0) shiftSpent = true;
            else shift = false;
        }
    }

    QtObject {
        id: layout

        readonly property bool compact: root.width < root.compactBelow
        // the keys are replaced: the wide ones have no layer to leave, and a
        // held shift never sees its finger lift.
        onCompactChanged: {
            mods.symbols = false;
            if (mods.holders.length > 0) mods.shift = false;
            mods.holders = [];
        }
        readonly property real columns: compact ? 10 : 13.5
        // keys stop growing before they turn into slabs or towers.
        readonly property real unit: Math.min(root.width / columns, root.height / 5 * 1.6, 120)
        readonly property real row: Math.min(root.height / 5, unit * 1.2)
        readonly property real gap: Math.max(4, Math.round(Math.min(unit, row) * 0.12))
        readonly property real text: Math.round(Math.min(unit * 0.36, (row - gap) * 0.42))

        // one entry per key, in units: its cell is x..x+w, and its touch target
        // from..to, which takes in the stagger at the row's ends.
        function keys(compact) {
            const out = [];
            const shifted = { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")",
                "-": "_", "=": "+", "[": "{", "]": "}", "\\": "|", ";": ":", "'": "\"", "`": "~", ",": "<", ".": ">", "/": "?" };
            const key = (kind, w) => ({ kind: kind, w: w, lo: "", hi: "" });
            const chars = (text, w) => text.split("").map(c => /[a-z]/.test(c)
                ? { kind: "letter", w: w, lo: c, hi: c.toUpperCase() }
                : { kind: "char", w: w, lo: c, hi: shifted[c] || c });
            const signs = (text, w) => text.split("").map(c => ({ kind: "char", w: w, lo: c, hi: c }));
            // layer: "" on both, else "letters" or "symbols"
            const add = (row, layer, x, keys) => {
                keys.forEach((k, i) => {
                    out.push(Object.assign({ row: row, layer: layer, x: x, from: i ? x : 0, to: i < keys.length - 1 ? x + k.w : columns }, k));
                    x += k.w;
                });
            };
            if (compact) {
                add(0, "", 0, chars("1234567890", 1));
                add(1, "letters", 0, chars("qwertyuiop", 1));
                add(2, "letters", 0.5, chars("asdfghjkl", 1));
                add(3, "letters", 0, [key("shift", 1.5)].concat(chars("zxcvbnm", 1), key("backspace", 1.5)));
                add(1, "symbols", 0, signs("-_=+[]{}\\|", 1));
                add(2, "symbols", 0.5, signs(";:'\"`~/", 9 / 7));
                add(3, "symbols", 0, signs(",.?<>", 1.7).concat(key("backspace", 1.5)));
                add(4, "", 0, [key("layer", 1.5), key("caps", 1.5), key("space", 4.25), key("submit", 2.75)]);
            } else {
                add(0, "", 0, chars("1234567890-=", 1).concat(key("backspace", 1.5)));
                add(1, "", 0.25, chars("qwertyuiop[]\\", 1));
                add(2, "", 0.75, chars("asdfghjkl;'`", 1));
                add(3, "", 0, [key("shift", 1.25)].concat(chars("zxcvbnm,./", 1), key("shift", 2.25)));
                add(4, "", 0, [key("caps", 2.25), key("space", 7.75), key("submit", 3.5)]);
            }
            return out;
        }
    }

    Item {
        id: board

        anchors.centerIn: parent
        width: Math.floor(layout.unit * layout.columns)
        height: Math.floor(layout.row * 5)

        Repeater {
            model: layout.keys(layout.compact)
            delegate: Key {}
        }
    }

    component Key: Item {
        id: key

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
        readonly property real glow: Math.max(0, Math.min(depth, 1))

        // submit was allowed when the finger landed, and ever since.
        property bool armed: false
        readonly property bool allowed: root.canSubmit && enabled && visible
        onAllowedChanged: if (!allowed) armed = false

        function down(): void {
            fingers++;
            if (types) mods.type(value);
            else if (kind === "shift" && fingers === 1) mods.shiftDown(key);
            else if (kind === "submit" && fingers === 1) armed = allowed;
            else if (kind === "caps") mods.caps = !mods.caps;
            else if (kind === "backspace") root.backspace();
            else if (kind === "layer") {
                mods.shift = false;
                mods.symbols = !mods.symbols;
            }
        }

        function up(inside: bool): void {
            if (fingers === 0 || --fingers > 0) return;
            const submits = armed && inside;
            armed = false;
            if (kind === "shift") mods.shiftUp(key, false);
            else if (submits) root.submit();
        }

        function cancel(): void {
            fingers = 0;
            armed = false;
            if (kind === "shift") mods.shiftUp(key, true);
        }

        objectName: "key-" + (modelData.lo || kind)
        visible: modelData.layer === "" || modelData.layer === (mods.symbols ? "symbols" : "letters")
        x: Math.round(modelData.from * layout.unit)
        y: Math.round(modelData.row * layout.row)
        width: Math.round(modelData.to * layout.unit) - x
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
            running: key.kind === "backspace" && key.fingers > 0
            onRunningChanged: if (!running) again = false
            onTriggered: {
                again = true;
                root.backspace();
            }
        }

        // not a MouseArea: Qt turns only the first finger into a mouse, so the
        // second thumb's keys would be lost.
        MultiPointTouchArea {
            anchors.fill: parent
            maximumTouchPoints: 10
            onPressed: points => points.forEach(() => key.down())
            onReleased: points => points.forEach(p => key.up(contains(Qt.point(p.x, p.y))))
            onCanceled: key.cancel()
        }

        // the rim is a gradient showing 1px around the face: light catches the
        // top edge and, fainter, the bottom one, like the wake target's.
        Rectangle {
            id: rim

            x: Math.round(key.modelData.x * layout.unit) - key.x + layout.gap / 2
            y: layout.gap / 2
            width: Math.round((key.modelData.x + key.modelData.w) * layout.unit) - Math.round(key.modelData.x * layout.unit) - layout.gap
            height: key.height - layout.gap
            radius: Math.min(width, height) * 0.27
            // the same few pixels on every key: a share of its width would
            // make the space bar lurch.
            scale: 1 - key.depth * Math.min(0.07, 7 / width)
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
            down();
            up(true);
        }
    }
}
