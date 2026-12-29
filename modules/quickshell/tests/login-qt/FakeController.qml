// what LoginScreen.qml uses of greetd/GreetdController.qml and GreetdState.qml,
// with the same order of changes, and PAM's side as functions.

import QtQuick

Item {
    id: root

    property QtObject model: QtObject {
        property string passwordBuffer: ""
        property bool unlocking: false
        property var sessionList: []
        property var sessionPaths: []
        property int currentSessionIndex: 0
    }
    // tst_session.qml has the picker, on the real controller.
    readonly property bool sessionsReady: false
    readonly property string currentSessionName: ""
    property bool supportsFingerprint: true
    property bool supportsExternalAuth: supportsFingerprint
    property bool active: false
    property bool awaitingExternalAuth: false
    property bool pendingPasswordResponse: false
    property bool passwordSubmitRequested: false
    property string authState: ""
    property string authFeedback: ""
    readonly property bool busy: model.unlocking || active || awaitingExternalAuth || pendingPasswordResponse

    /** the passwords PAM was given, and the sessions started. */
    property var responses: []
    property int sessions: 0

    function setPassword(password: string): void {
        model.passwordBuffer = password;
        if (!password) passwordSubmitRequested = false;
    }

    function dismissPasswordPrompt(): void {
        pendingPasswordResponse = false;
        active = false;
    }

    function startPasswordAuth(): void {
        start(true);
    }

    function startExternalAuth(): void {
        start(false);
    }

    function start(submit: bool): void {
        if (model.unlocking) return;
        if (active) {
            if (pendingPasswordResponse && submit) respond();
            else if (submit) passwordSubmitRequested = true;
            return;
        }
        if (!submit && !supportsExternalAuth) return;
        passwordSubmitRequested = submit;
        awaitingExternalAuth = !submit;
        sessions++;
        active = true;
    }

    function respond(): void {
        pendingPasswordResponse = false;
        passwordSubmitRequested = false;
        awaitingExternalAuth = false;
        responses = responses.concat([model.passwordBuffer]);
        model.passwordBuffer = "";
    }

    function settle(): void {
        awaitingExternalAuth = false;
        pendingPasswordResponse = false;
        passwordSubmitRequested = false;
    }

    /** PAM asks for the password. answers with any buffer, asked to or not, to catch a draft in it. */
    function prompt(): void {
        awaitingExternalAuth = false;
        pendingPasswordResponse = true;
        if (model.passwordBuffer) passwordSubmitRequested = true;
        if (passwordSubmitRequested) respond();
    }

    function fail(state: string, feedback: string): void {
        settle();
        model.unlocking = false;
        authState = state;
        authFeedback = feedback;
        model.passwordBuffer = "";
        active = false;
    }

    function succeed(): void {
        settle();
        authState = "";
        authFeedback = "";
        model.unlocking = true;
    }
}
