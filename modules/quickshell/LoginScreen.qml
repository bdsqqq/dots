// LoginScreen.qml
// the login screen: the wake prompt's glass on black, at the same place and
// size, so waking and signing in read as one object. for a password the disc
// itself becomes the field, over an on-screen keyboard.
//
// QtQuick only, so it runs without Quickshell or greetd: colours and the font
// are handed in, and everything it knows comes from `controller` and `model`
// (greetd/README.md).
//
// the password being typed lives in the field and nowhere else. only submit()
// hands it over: `model.passwordBuffer` is what the controller gives to PAM, so
// a draft must never be in there.
//
// PAM asks for the fingerprint first and takes no password until that ends. one
// submitted meanwhile is queued by the controller; back() withdraws it. once PAM
// asks for the password there is no way back to the fingerprint but a new
// session. Back leaves that prompt; only a separate tap starts a new scan.
//
// @prop controller - GreetdController
// @prop model - GreetdState
// @prop draftTimeout - ms without a key until a draft is dropped
// @prop passwordOpen - read-only: the field and the keyboard are up
// @prop canSubmit - read-only: there is a draft and something to give it to
// @fn openPassword(), back(), submit()

pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Shapes

FocusScope {
    id: root

    required property var controller
    required property var model
    property color ink: "#F5F5F5"
    property color muted: "#B8B8B8"
    property string fontFamily: "SF Pro"
    property int draftTimeout: 60000

    readonly property alias passwordOpen: ui.open
    readonly property bool canSubmit: input.length > 0 && !locked

    // 1 on the built-in panel at 1280x800. cage has no scaling, so there the
    // same panel is 1920x1200 and this keeps everything as large to a finger.
    readonly property real unit: Math.min(width, height) / 800

    readonly property bool reader: controller.supportsFingerprint
    readonly property bool external: controller.supportsExternalAuth
    readonly property bool unlocking: model.unlocking
    readonly property bool queued: controller.passwordSubmitRequested
    /** PAM wants the password now. */
    readonly property bool prompted: controller.pendingPasswordResponse
    readonly property bool listening: external && !unlocking && !ui.submitted && (controller.awaitingExternalAuth || ui.withdrawn)
    readonly property bool checking: controller.busy && !unlocking && !queued && !listening && !prompted
    /** nothing can be typed or sent. */
    readonly property bool locked: unlocking || queued || checking

    readonly property string status: {
        if (queued && external) return "Waiting for the " + (reader ? "fingerprint reader" : "security key") + " first";
        if (queued || checking) return "Checking";
        return ui.trouble;
    }

    function openPassword(): void {
        if (unlocking) return;
        sessions.open = false;
        ui.trouble = "";
        ui.open = true;
        input.forceActiveFocus();
    }

    /** drops what was typed, and a password that PAM hasn't been given yet. */
    function back(): void {
        if (checking || unlocking) return;
        const wasQueued = queued;
        forget();
        ui.withdrawn = wasQueued && controller.busy;
        ui.submitted = false;
        ui.trouble = "";
        ui.open = false;
        if (external && prompted) controller.dismissPasswordPrompt();
    }

    function submit(): void {
        if (!canSubmit) return;
        const password = input.text;
        input.clear();
        ui.trouble = "";
        ui.withdrawn = false;
        ui.submitted = true;
        controller.setPassword(password);
        controller.startPasswordAuth();
    }

    function forget(): void {
        input.clear();
        if (model.passwordBuffer !== "" || queued) controller.setPassword("");
    }

    function tapDisc(): void {
        if (!disc.interactive) return;
        if (listening) return hint.restart();
        if (!external || controller.busy) return openPassword();
        ui.trouble = "";
        controller.startExternalAuth();
    }

    focus: true
    Component.onCompleted: input.forceActiveFocus()
    onUnlockingChanged: {
        if (!unlocking) return;
        // a fingerprint can win over a draft or a queued password.
        forget();
        ui.trouble = "";
        ui.open = false;
    }

    QtObject {
        id: ui

        property bool open: false
        /** what went wrong last, until something is done about it. */
        property string trouble: ""
        /** a queued password was taken back; its session still wants a finger. */
        property bool withdrawn: false
        /** this session was given a password, or will be. */
        property bool submitted: false

        // the controller's messages are "what - and more", in lower case.
        function sentence(message: string): string {
            return message.split(" - ").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(". ");
        }

        // a draft stays: it is not what failed, it would have been cleared.
        function failed(): void {
            // the controller blames the password for every refusal.
            trouble = root.controller.authState === "fail" && !submitted
                ? "Couldn't sign in. Try again"
                : sentence(root.controller.authFeedback) || "Something went wrong";
            disc.nudge();
        }
    }

    Connections {
        target: root.controller

        // the same failure twice changes neither authState nor authFeedback, but
        // each one ends its session.
        function onBusyChanged() {
            if (root.controller.busy) return;
            if (["fail", "error", "max"].includes(root.controller.authState)) ui.failed();
            ui.withdrawn = false;
            ui.submitted = false;
        }

        function onPendingPasswordResponseChanged() {
            if (!root.prompted || root.queued) return;
            ui.withdrawn = false;
            ui.submitted = false;
        }
    }

    Timer {
        id: abandoned
        interval: root.draftTimeout
        onTriggered: {
            input.clear();
            ui.open = false;
        }
    }

    Timer {
        id: hint
        interval: 2500
    }

    component Glyph: Shape {
        id: glyph
        property string path
        property color color: root.ink
        property real weight: 1.7
        width: 24
        height: 24
        preferredRendererType: Shape.CurveRenderer
        ShapePath {
            strokeColor: glyph.color
            strokeWidth: glyph.weight
            fillColor: "transparent"
            capStyle: ShapePath.RoundCap
            joinStyle: ShapePath.RoundJoin
            PathSvg { path: glyph.path }
        }
    }

    component Label: Text {
        color: root.ink
        font.family: root.fontFamily
        horizontalAlignment: Text.AlignHCenter
        textFormat: Text.PlainText
    }

    Rectangle {
        anchors.fill: parent
        color: "black"
    }

    Item {
        id: stage

        /** 0: the disc, 1: the field. */
        property real turn: root.passwordOpen ? 1 : 0
        // each side is gone before the other shows, so they never overlap.
        readonly property real face: Math.max(0, 1 - turn * 2.5)
        readonly property real field: Math.max(0, turn * 2 - 1)

        function between(a: real, b: real): real {
            return a + (b - a) * turn;
        }

        Behavior on turn { NumberAnimation { duration: 340; easing.type: Easing.OutCubic } }

        anchors.fill: parent

        LoginGlass {
            id: disc
            objectName: "loginDisc"

            readonly property real across: 360 * root.unit
            readonly property real fieldY: keyboard.home - Math.min(220 * root.unit, keyboard.home / 2)

            width: stage.between(across, 480 * root.unit)
            height: stage.between(across, 72 * root.unit)
            // beside the back button, the two of them in the middle.
            x: (parent.width - width) / 2 + (stage.turn * 44 + sway * 12) * root.unit
            y: stage.between(parent.height / 2, fieldY) - height / 2
            interactive: !root.passwordOpen && !root.unlocking && !root.queued && !root.checking
            ring: root.passwordOpen ? 0 : root.unlocking ? 0.96 : root.listening ? 0.5 : 0.2
            onTapped: root.tapDisc()

            Accessible.role: Accessible.Button
            Accessible.name: title.text + ". " + note.text

            Item {
                id: face
                anchors.centerIn: parent
                opacity: stage.face
                visible: opacity > 0
                scale: root.unit

                Glyph {
                    x: -width / 2
                    y: -45 - height / 2
                    scale: 3
                    path: root.reader && !root.prompted
                        ? "M5.1 5.2 A9.6 9.6 0 0 1 20.6 7.7 M21.5 11 C21.7 12.6 21.6 14 21.3 15.6 M2.5 14.6 C2.2 12.4 2.3 10.4 3.1 8.4"
                            + " M4.9 18.2 C5.5 16.2 5.7 14.2 5.7 12 A6.3 6.3 0 0 1 18.3 12 C18.3 14.6 18.1 16.8 17.4 19"
                            + " M8 20.6 C8.7 17.8 8.9 15 8.9 12 A3.1 3.1 0 0 1 15.1 12 C15.1 15.4 14.8 18.6 13.9 21.6"
                            + " M12 12 C12 15.4 11.7 18.6 10.9 21.8"
                        : root.external && !root.prompted
                            ? "M12 13.5 A4.5 4.5 0 1 1 12.01 13.5 M12 13.5 V22 M12 21.5 H15.5 M12 17.8 H14.8"
                            : "M7 10.5 H17 A2 2 0 0 1 19 12.5 V18.5 A2 2 0 0 1 17 20.5 H7 A2 2 0 0 1 5 18.5 V12.5 A2 2 0 0 1 7 10.5 Z M8 10.5 V7.5 A4 4 0 0 1 16 7.5 V10.5"
                    weight: root.reader && !root.prompted ? 1.05 : 1.3
                }

                Label {
                    id: title
                    x: -width / 2
                    y: 20
                    font.pixelSize: 21
                    font.weight: Font.DemiBold
                    text: root.unlocking ? "Signing in" : root.checking || root.queued ? "Checking" : "Sign in"
                }

                Label {
                    id: note
                    x: -width / 2
                    y: 52
                    width: 270
                    wrapMode: Text.WordWrap
                    maximumLineCount: 3
                    elide: Text.ElideRight
                    color: root.muted
                    font.pixelSize: 16
                    text: {
                        if (root.unlocking || root.checking || root.queued) return "";
                        if (ui.trouble) return ui.trouble;
                        if (!root.external || root.prompted) return "Tap to enter your password";
                        const what = root.reader ? "fingerprint reader" : "security key";
                        if (hint.running && root.listening) return "Use the " + what + ", not the screen";
                        return root.listening ? "Touch the " + what : "Tap to use the " + what;
                    }
                }
            }

            Item {
                anchors.fill: parent
                opacity: stage.field

                TextInput {
                    id: input
                    objectName: "passwordInput"

                    // focused on the disc too, so the first key of a keyboard
                    // is already the first of the password.
                    focus: true
                    anchors.verticalCenter: parent.verticalCenter
                    x: 30 * root.unit
                    width: parent.width - x - 76 * root.unit
                    height: 32 * root.unit
                    verticalAlignment: TextInput.AlignVCenter
                    clip: true
                    readOnly: root.locked
                    echoMode: TextInput.Password
                    passwordCharacter: "\u25CF"
                    passwordMaskDelay: 0
                    inputMethodHints: Qt.ImhHiddenText | Qt.ImhSensitiveData | Qt.ImhNoPredictiveText | Qt.ImhNoAutoUppercase
                    selectByMouse: false
                    color: root.ink
                    font.family: root.fontFamily
                    font.pixelSize: 15 * root.unit
                    font.letterSpacing: 4 * root.unit
                    // it doesn't blink: nothing here moves on its own.
                    cursorDelegate: Rectangle {
                        width: Math.max(1, Math.round(2 * root.unit))
                        height: 24 * root.unit
                        y: (input.height - height) / 2
                        color: root.ink
                        visible: root.passwordOpen && !root.locked
                    }
                    onTextChanged: {
                        if (length > 0) abandoned.restart();
                        else abandoned.stop();
                    }
                    onTextEdited: {
                        if (length === 0) return;
                        sessions.open = false;
                        if (!root.passwordOpen) root.openPassword();
                        ui.trouble = "";
                    }
                    Keys.onEscapePressed: {
                        if (sessions.open) sessions.open = false;
                        else root.back();
                    }
                    Keys.onReturnPressed: event => enter(event)
                    Keys.onEnterPressed: event => enter(event)

                    function enter(event: var): void {
                        // held down, it would submit or start over again and again.
                        if (event.isAutoRepeat) return;
                        if (root.passwordOpen) root.submit();
                        else root.tapDisc();
                    }

                    Accessible.role: Accessible.EditableText
                    Accessible.name: "Password"
                    Accessible.passwordEdit: true
                }

                Label {
                    anchors.verticalCenter: parent.verticalCenter
                    x: input.x + 6 * root.unit
                    visible: input.length === 0 && !root.queued && !root.checking
                    text: "Password"
                    color: root.muted
                    font.pixelSize: 19 * root.unit
                }

                Rectangle {
                    objectName: "passwordSubmit"
                    anchors.right: parent.right
                    anchors.rightMargin: 10 * root.unit
                    anchors.verticalCenter: parent.verticalCenter
                    width: 52 * root.unit
                    height: width
                    radius: width / 2
                    color: root.canSubmit ? root.ink : Qt.rgba(1, 1, 1, 0.08)
                    scale: press.pressed ? 0.94 : 1
                    Behavior on scale { NumberAnimation { duration: 80 } }

                    Glyph {
                        anchors.centerIn: parent
                        scale: root.unit
                        path: "M5 12 H19 M13 6 L19 12 L13 18"
                        weight: 2.2
                        color: root.canSubmit ? "#101010" : "#737373"
                    }

                    MouseArea {
                        id: press
                        anchors.fill: parent
                        anchors.margins: -10 * root.unit
                        enabled: root.passwordOpen && root.canSubmit
                        onClicked: root.submit()
                    }

                    Accessible.role: Accessible.Button
                    Accessible.name: "Sign in"
                    Accessible.onPressAction: if (visible && press.enabled) root.submit()
                }
            }
        }

        LoginGlass {
            objectName: "passwordBack"
            width: 72 * root.unit
            height: width
            x: (parent.width - 568 * root.unit) / 2
            y: disc.fieldY - height / 2
            visible: stage.field > 0
            opacity: stage.field
            light: root.checking ? 0.5 : 1
            interactive: root.passwordOpen && !root.checking
            onTapped: root.back()

            Glyph {
                anchors.centerIn: parent
                anchors.horizontalCenterOffset: -1.5 * root.unit
                scale: 1.1 * root.unit
                path: "M14.5 5.5 L8 12 L14.5 18.5"
                weight: 2
            }

            Accessible.role: Accessible.Button
            Accessible.name: "Back"
        }

        Label {
            objectName: "loginStatus"
            anchors.horizontalCenter: parent.horizontalCenter
            y: disc.fieldY + 56 * root.unit
            width: Math.min(parent.width - 48 * root.unit, 640 * root.unit)
            wrapMode: Text.WordWrap
            opacity: stage.field
            visible: opacity > 0
            text: root.status
            color: root.ink
            font.pixelSize: 17 * root.unit
        }

        LoginGlass {
            objectName: "usePassword"
            width: 210 * root.unit
            height: 64 * root.unit
            x: (parent.width - width) / 2
            // under the ring, in the middle of what is left.
            y: parent.height / 2 + (200 + 100) * root.unit - height / 2
            visible: root.external && !root.unlocking && stage.face > 0
            opacity: stage.face
            interactive: !root.passwordOpen
            onTapped: root.openPassword()

            Label {
                anchors.centerIn: parent
                text: "Use password"
                font.pixelSize: 18 * root.unit
                font.weight: Font.Medium
            }

            Accessible.role: Accessible.Button
            Accessible.name: "Use password"
        }

        LoginKeyboard {
            id: keyboard
            objectName: "loginKeyboard"

            readonly property real home: parent.height - height - 36 * root.unit
            property real lift: 0
            readonly property real maxLift: Math.max(0, home - disc.fieldY - 144 * root.unit)

            width: parent.width - 56 * root.unit
            height: 240 * root.unit
            x: (parent.width - width) / 2
            y: home - Math.min(maxLift, lift) + (1 - stage.turn) * 60 * root.unit
            visible: stage.field > 0
            opacity: stage.field * (root.locked ? 0.45 : 1)
            enabled: root.passwordOpen && !root.locked
            canSubmit: root.canSubmit
            submitText: "Sign in"
            fontFamily: root.fontFamily
            onTyped: value => {
                if (root.locked) return;
                ui.trouble = "";
                input.insert(input.cursorPosition, value);
            }
            onBackspace: if (!root.locked && input.cursorPosition > 0) input.remove(input.cursorPosition - 1, input.cursorPosition)
            onSubmit: root.submit()
        }

        Item {
            id: grip
            objectName: "keyboardGrip"
            width: 156 * root.unit
            height: 44 * root.unit
            x: (parent.width - width) / 2 + keyboard.centerOffset
            y: keyboard.y - height
            opacity: keyboard.opacity * (1 - keyboard.separation)
            visible: opacity > 0
            enabled: keyboard.enabled && !keyboard.split

            Rectangle {
                anchors.centerIn: parent
                width: (move.pressed ? 80 : 68) * root.unit
                height: 5 * root.unit
                radius: height / 2
                color: move.pressed ? root.ink : "#797979"
            }

            MouseArea {
                id: move
                anchors.fill: parent
                preventStealing: true
                property point origin
                property real startX
                property real startLift
                onPressed: mouse => {
                    origin = mapToItem(stage, mouse.x, mouse.y);
                    startX = keyboard.centerOffset;
                    startLift = Math.min(keyboard.maxLift, keyboard.lift);
                }
                onPositionChanged: mouse => {
                    if (!pressed) return;
                    const p = mapToItem(stage, mouse.x, mouse.y);
                    keyboard.floatX = Math.max(-keyboard.travel, Math.min(keyboard.travel, startX + p.x - origin.x));
                    keyboard.lift = Math.max(0, Math.min(keyboard.maxLift, startLift + origin.y - p.y));
                }
            }
        }
    }

    // in the corner the disc, the field and the keyboard all leave free, so it
    // stays put when they change places.
    LoginSessions {
        id: sessions
        objectName: "loginSessions"
        anchors.fill: parent
        controller: root.controller
        model: root.model
        unit: root.unit
        ink: root.ink
        muted: root.muted
        fontFamily: root.fontFamily
    }
}
