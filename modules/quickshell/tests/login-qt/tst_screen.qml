// the real LoginScreen.qml, by touch and by keyboard, offscreen, on a stand-in
// for the controller:
//   QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software <qtdeclarative>/bin/qmltestrunner -import <qtdeclarative>/lib/qt-6/qml -input tst_screen.qml

import QtQuick
import QtTest
import "../.." as UI

Item {
    id: stage

    width: 1280
    height: 800

    Component { id: controllers; FakeController {} }
    Component { id: screens; UI.LoginScreen { anchors.fill: parent } }

    TestCase {
        name: "LoginScreen"
        when: windowShown

        readonly property string timeout: "authentication error - try again"

        property var pam
        property var screen

        function named(name) {
            const item = findChild(screen, name);
            verify(item, name);
            return item;
        }

        function open(reader) {
            pam = createTemporaryObject(controllers, stage, { supportsFingerprint: reader });
            if (reader) pam.startExternalAuth();
            screen = createTemporaryObject(screens, stage, { controller: pam, model: pam.model });
            waitForRendering(screen);
        }

        // before the controller it reads.
        function cleanup() {
            screen.destroy();
            wait(0);
        }

        function tap(name) {
            const item = named(name);
            const touch = touchEvent(item);
            touch.press(0, item, item.width / 2, item.height / 2).commit();
            touch.release(0, item, item.width / 2, item.height / 2).commit();
        }

        function type(text) {
            for (const key of text) keyClick(key);
        }

        function enter() {
            keyClick(Qt.Key_Return);
        }

        /** the field has come up, or gone. */
        function turned() {
            tryCompare(named("loginKeyboard"), "opacity", screen.passwordOpen ? screen.locked ? 0.45 : 1 : 0);
        }

        function draft() {
            return named("passwordInput").text;
        }

        function status() {
            return named("loginStatus").text;
        }

        function disc() {
            return named("loginDisc").Accessible.name;
        }

        function test_floatMovesWithinReachWithoutEditing() {
            open(true);
            type("abc");
            const keyboard = named("loginKeyboard");
            const grip = named("keyboardGrip");
            tryVerify(() => grip.opacity === 1);
            verify(keyboard.boardWidth < screen.width * 0.55);
            verify(keyboard.boardHeight <= screen.height * 0.31);
            const start = grip.mapToItem(stage, grip.width / 2, grip.height / 2);
            const t = touchEvent(stage);
            t.press(0, stage, start.x, start.y).commit();
            t.move(0, stage, start.x + 185, start.y - 46).commit();
            t.release(0, stage, start.x + 185, start.y - 46).commit();
            verify(Math.abs(keyboard.centerOffset - 185) < 2);
            verify(Math.abs(keyboard.home - keyboard.y - 46) < 2);
            compare(draft(), "abc");
            compare(pam.responses, []);
            verify(named("passwordInput").activeFocus);
        }

        function test_splitAndMergeKeepDraftAndFocus() {
            open(true);
            type("abc");
            const keyboard = named("loginKeyboard");
            tryVerify(() => keyboard.opacity === 1);
            const t = touchEvent(stage);
            for (const splitting of [true, false]) {
                const f = named("key-f"), j = named("key-j");
                const l = f.mapToItem(stage, f.width / 2, f.height / 2);
                const r = j.mapToItem(stage, j.width / 2, j.height / 2);
                const dx = splitting ? 160 : -160;
                t.press(0, stage, l.x, l.y).press(1, stage, r.x, r.y).commit();
                t.move(0, stage, l.x - dx, l.y).move(1, stage, r.x + dx, r.y).commit();
                t.release(0, stage, l.x - dx, l.y).release(1, stage, r.x + dx, r.y).commit();
                tryCompare(keyboard, "split", splitting);
                tryCompare(keyboard, "separation", splitting ? 1 : 0);
                compare(draft(), "abc");
                compare(pam.model.passwordBuffer, "");
                compare(pam.responses, []);
                verify(named("passwordInput").activeFocus);
            }
        }

        function test_firstKeyOpensAndCounts() {
            open(true);
            type("hunter");
            verify(screen.passwordOpen);
            compare(draft(), "hunter");
        }

        function test_draftIsNeverHandedOver() {
            open(true);
            type("hunter");
            compare(pam.model.passwordBuffer, "");
            pam.prompt();
            compare(pam.responses, []);
            compare(draft(), "hunter");
            enter();
            enter();
            enter();
            compare(pam.responses, ["hunter"]);
            compare(draft(), "");
            compare(pam.model.passwordBuffer, "");
        }

        function test_nothingToSubmit() {
            open(true);
            pam.prompt();
            tap("usePassword");
            turned();
            enter();
            tap("passwordSubmit");
            named("loginKeyboard").submit();
            compare(pam.responses, []);
            compare(pam.sessions, 1);
        }

        function test_screenKeys() {
            open(false);
            tap("loginDisc");
            turned();
            const keyboard = named("loginKeyboard");
            keyboard.typed("a");
            keyboard.typed("B");
            keyboard.typed("!");
            keyboard.backspace();
            compare(draft(), "aB");
            keyboard.submit();
            keyboard.submit();
            verify(!keyboard.enabled);
            pam.prompt();
            compare(pam.responses, ["aB"]);
        }

        function test_queuedIsLockedAndCanBeWithdrawn() {
            open(true);
            type("abc");
            turned();
            enter();
            verify(screen.queued);
            compare(status(), "Waiting for the fingerprint reader first");
            type("zz");
            compare(draft(), "");
            tap("passwordBack");
            verify(!screen.passwordOpen);
            compare(pam.model.passwordBuffer, "");
            pam.prompt();
            compare(pam.responses, []);
        }

        function test_withdrawnFromItsOwnSession() {
            open(true);
            pam.fail("error", timeout);
            type("abc");
            enter();
            compare(pam.sessions, 2);
            keyClick(Qt.Key_Escape);
            // PAM still wants the finger, though the controller doesn't say so.
            verify(disc().includes("Touch the fingerprint reader"), disc());
            pam.prompt();
            compare(pam.responses, []);
            verify(disc().includes("enter your password"), disc());
        }

        function test_promptedDiscOpensThePassword() {
            open(true);
            verify(disc().includes("Touch the fingerprint reader"), disc());
            tap("loginDisc");
            verify(!screen.passwordOpen);
            verify(disc().includes("not the screen"), disc());
            pam.prompt();
            verify(disc().includes("enter your password"), disc());
            tap("loginDisc");
            verify(screen.passwordOpen);
            compare(pam.sessions, 1);
            verify(pam.pendingPasswordResponse);
        }

        function test_accessibleBackLeavesPromptWithoutStartingAnotherScan() {
            open(true);
            pam.prompt();
            named("usePassword").Accessible.pressAction();
            tryVerify(() => named("passwordBack").visible);
            type("abc");
            named("passwordBack").Accessible.pressAction();
            verify(!screen.passwordOpen);
            verify(!pam.busy);
            compare(pam.sessions, 1);
            compare(pam.responses, []);
            named("loginDisc").Accessible.pressAction();
            compare(pam.sessions, 2);
            verify(pam.awaitingExternalAuth);
        }

        function test_accessibleSubmit() {
            open(false);
            named("loginDisc").Accessible.pressAction();
            tryVerify(() => named("passwordSubmit").visible);
            type("abc");
            named("passwordSubmit").Accessible.pressAction();
            pam.prompt();
            compare(pam.responses, ["abc"]);
        }

        function test_idleDiscTriesAgain() {
            open(true);
            pam.fail("error", timeout);
            verify(disc().includes("Try again"), disc());
            wait(600);
            compare(pam.sessions, 1);
            tap("loginDisc");
            compare(pam.sessions, 2);
            verify(!screen.passwordOpen);
            verify(disc().includes("Touch the fingerprint reader"), disc());
        }

        function test_failureKeepsTheDraft() {
            open(true);
            type("abc");
            pam.fail("error", timeout);
            verify(screen.passwordOpen);
            compare(draft(), "abc");
            type("d");
            wait(600);
            compare(pam.sessions, 1);
            compare(pam.model.passwordBuffer, "");
            enter();
            compare(pam.sessions, 2);
            pam.prompt();
            compare(pam.responses, ["abcd"]);
        }

        function test_refusalWithoutAPassword() {
            open(true);
            type("abc");
            pam.fail("fail", "incorrect password");
            compare(status(), "Couldn't sign in. Try again");
            compare(draft(), "abc");
        }

        function test_abandonedDraft() {
            open(true);
            screen.draftTimeout = 500;
            type("a");
            wait(300);
            type("b");
            wait(300);
            compare(draft(), "ab");
            tryCompare(screen, "passwordOpen", false, 1000);
            compare(draft(), "");
            compare(pam.responses, []);
        }

        function test_fingerprintWins_data() {
            return [{ tag: "draft", submit: false }, { tag: "queued", submit: true }];
        }

        function test_fingerprintWins(data) {
            open(true);
            type("abc");
            if (data.submit) enter();
            pam.succeed();
            compare(draft(), "");
            compare(pam.model.passwordBuffer, "");
            compare(pam.responses, []);
            type("q");
            verify(!screen.passwordOpen);
            compare(draft(), "");
        }

        function test_sameFailureTwice() {
            open(false);
            for (const password of ["a", "b"]) {
                type(password);
                compare(status(), "");
                enter();
                pam.prompt();
                compare(status(), "Checking");
                pam.fail("fail", "incorrect password");
                compare(status(), "Incorrect password");
                compare(draft(), "");
                verify(screen.passwordOpen);
            }
            compare(pam.responses, ["a", "b"]);
        }

        function test_missingSession_data() {
            return [{ tag: "reader", reader: true }, { tag: "no reader", reader: false }];
        }

        function test_missingSession(data) {
            open(data.reader);
            if (!data.reader) {
                type("abc");
                enter();
                pam.prompt();
            }
            pam.fail("error", "selected session is unavailable");
            const said = data.reader ? disc() : status();
            verify(said.includes("Selected session is unavailable"), said);
            type("d");
            compare(draft(), "d");
            enter();
            compare(pam.sessions, 2);
        }

        function test_infoAfterThePassword() {
            open(true);
            pam.prompt();
            type("abc");
            enter();
            // the controller takes any message for a reader's.
            pam.awaitingExternalAuth = true;
            compare(status(), "Checking");
            verify(!screen.canSubmit);
        }

        function test_noReader() {
            open(false);
            verify(!named("usePassword").visible);
            tap("loginDisc");
            verify(screen.passwordOpen);
        }

        function test_nothingToUndoOrCopy() {
            open(false);
            type("abc");
            enter();
            pam.prompt();
            pam.fail("fail", "incorrect password");
            keyClick(Qt.Key_Z, Qt.ControlModifier);
            compare(draft(), "");
            type("d");
            keyClick(Qt.Key_A, Qt.ControlModifier);
            keyClick(Qt.Key_C, Qt.ControlModifier);
            named("passwordInput").clear();
            keyClick(Qt.Key_V, Qt.ControlModifier);
            compare(draft(), "");
        }

        function test_slidingOffIsNoTap() {
            open(false);
            const glass = named("loginDisc");
            const touch = touchEvent(glass);
            touch.press(0, glass, 180, 180).commit();
            // Qt keeps only the last move of a frame.
            for (const at of [[180, 100], [-80, 180], [180, 180]]) {
                touch.move(0, glass, at[0], at[1]).commit();
                wait(50);
            }
            touch.release(0, glass, 180, 180).commit();
            verify(!screen.passwordOpen);
            tryCompare(glass, "moving", false);
        }
    }
}
