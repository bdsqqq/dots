// the session picker by touch, on the real LoginScreen.qml, GreetdController.qml
// and GreetdState.qml; only Quickshell's own types are stubs (stubs/), so the
// test answers for the directories, the files and greetd. needs run.ts.

import QtQuick
import QtTest
import Quickshell
import Quickshell.Services.Greetd
import "../.." as UI
import "../../greetd" as Greet

Item {
    id: stage

    width: 1280
    height: 800

    Component { id: controllers; Greet.GreetdController {} }
    Component { id: screens; UI.LoginScreen { anchors.fill: parent } }

    TestCase {
        name: "SessionPicker"
        when: windowShown

        readonly property string dir: "/sw/share/wayland-sessions/"
        readonly property string niri: dir + "niri.desktop"
        readonly property string steam: dir + "gamescope-wayland.desktop"
        readonly property var contents: ({
            "niri.desktop": "[Desktop Entry]\nName=Niri\nExec=niri-session\n",
            "gamescope-wayland.desktop": "[Desktop Entry]\nName=SteamOS (gamescope)\nExec=start-gamescope-session\n",
            "sway.desktop": "[Desktop Entry]\nName=Sway\nExec=sway\n"
        })

        property var auth
        property var screen

        function answer(path, text) {
            const file = Quickshell.files.find(f => f.path === path);
            verify(file, path);
            file.answer(text);
        }

        function listing(folder) {
            const model = Quickshell.folders.find(f => String(f.folder) === "file://" + folder);
            verify(model, folder);
            return model;
        }

        /** its directory lists it, but it is still being read. */
        function listed(path) {
            const model = listing(path.slice(0, path.lastIndexOf("/")));
            model.answer(model.paths.concat([path]));
        }

        function read(path) {
            answer(path, contents[path.split("/").pop()]);
        }

        function found(path) {
            listed(path);
            read(path);
        }

        /** the directories that haven't, except one, say they are empty. */
        function rest(except) {
            for (const f of Quickshell.folders) if (f.status !== 1 && String(f.folder) !== "file://" + except) f.answer([]);
        }

        function open(paths) {
            Greetd.state = GreetdPhase.Inactive;
            Greet.GreetdState.resetSessions();
            Greet.GreetdState.clearCredentials();
            auth = createTemporaryObject(controllers, stage);
            if (!Greet.GreetdSettings.settingsLoaded) {
                answer("/mock/settings.json", "");
                answer("/mock/memory.json", "");
            }
            verify(Greet.GreetdSettings.settingsLoaded && Greet.GreetdMemory.memoryReady);
            answer("/etc/pam.d/greetd", "auth sufficient pam_fprintd.so\nauth required pam_unix.so\n");
            screen = createTemporaryObject(screens, stage, { controller: auth, model: Greet.GreetdState });
            auth.setUsername("igor");
            for (const path of paths) found(path);
            waitForRendering(screen);
            Greetd.calls = [];
            Quickshell.exits = [];
        }

        // before the controller it reads.
        function cleanup() {
            screen.destroy();
            wait(0);
        }

        function ready(paths) {
            open(paths);
            rest();
            verify(auth.sessionsReady);
            tryCompare(named("loginSessions"), "opacity", 1);
        }

        function named(name) {
            const item = findChild(screen, name);
            verify(item, name);
            return item;
        }

        function tapAt(x, y) {
            const touch = touchEvent(stage);
            touch.press(0, stage, x, y).commit();
            touch.release(0, stage, x, y).commit();
        }

        function tap(name) {
            const item = named(name);
            verify(item.width >= 44 && item.height >= 44, name + " is big enough");
            const at = item.mapToItem(stage, item.width / 2, item.height / 2);
            tapAt(at.x, at.y);
        }

        function choose(name) {
            tap("sessionButton");
            tryCompare(named("sessionMenu"), "opacity", 1);
            tap("session-" + name);
            verify(!named("loginSessions").open);
        }

        function shown() {
            return named("sessionName").text;
        }

        function launches() {
            return Greetd.calls.filter(c => c.includes("launch"));
        }

        /** the one launch, asked for once PAM is happy. */
        function launch() {
            tryVerify(() => launches().length > 0);
            wait(200);
            compare(launches().length, 1);
            return launches()[0].slice(7);
        }

        function launched() {
            Greetd.succeed();
            return launch();
        }

        /** PAM is happy, and nothing happens. */
        function held() {
            Greetd.succeed();
            wait(300);
            compare(Greetd.calls, []);
            verify(screen.unlocking);
            compare(Quickshell.exits, []);
        }

        function test_heldUntilTheFirstFile() {
            open([]);
            held();
            found(niri);
            compare(Greetd.calls, []);
            rest();
            compare(launch(), "niri-session");
        }

        function test_heldUntilTheDefaultIsRead() {
            open([steam]);
            listed(niri);
            rest();
            verify(!auth.sessionsReady);
            held();
            read(niri);
            compare(launch(), "niri-session");
            compare(auth.currentSessionName, "Niri");
        }

        function test_heldLongerThanAnyTimeout() {
            open([steam]);
            auth.defaultAuthTimeoutMs = 400;
            auth.externalAuthTimeoutMs = 400;
            held();
            wait(700);
            compare(Greetd.calls, []);
            verify(screen.unlocking);
            found(niri);
            rest();
            compare(launch(), "niri-session");
        }

        function test_failedLaunchGoesBackToTheDefault() {
            open([steam]);
            // it took too long, so what there is has to do.
            auth.settleSessions();
            compare(shown(), "SteamOS (gamescope)");
            compare(launched(), "start-gamescope-session");
            found(niri);
            rest();
            wait(50);
            compare(shown(), "SteamOS (gamescope)");
            Greetd.fail("no");
            verify(!screen.unlocking);
            compare(shown(), "Niri");
            Greetd.calls = [];
            tap("loginDisc");
            compare(launched(), "niri-session");
        }

        function test_directoryThatNeverAnswers_data() {
            return [
                { tag: "default known", paths: [steam, niri], name: "Niri", command: "niri-session" },
                { tag: "default unknown", paths: [steam], name: "SteamOS (gamescope)", command: "start-gamescope-session" }
            ];
        }

        function test_directoryThatNeverAnswers(data) {
            open(data.paths);
            rest("/other/share/wayland-sessions");
            held();
            tryVerify(() => launches().length > 0, 3500);
            compare(launch(), data.command);
            compare(shown(), data.name);
        }

        function test_fileThatNeverAnswers() {
            open([niri]);
            listed(steam);
            rest();
            held();
            tryVerify(() => launches().length > 0, 3500);
            compare(launch(), "niri-session");
        }

        function test_defaultReadAfterTheBound() {
            open([steam]);
            listed(niri);
            listed(dir + "sway.desktop");
            rest();
            tryCompare(auth, "sessionsReady", true, 3500);
            compare(shown(), "SteamOS (gamescope)");
            read(niri);
            tryVerify(() => shown() === "Niri");
        }

        function test_nothingFoundExits_data() {
            return [{ tag: "signed in", signedIn: true }, { tag: "waiting", signedIn: false }];
        }

        function test_nothingFoundExits(data) {
            open([]);
            if (data.signedIn) held();
            rest();
            compare(Quickshell.exits, [1]);
            // the next greeter needs greetd's one session.
            compare(Greetd.calls, ["cancel"]);
        }

        function test_nothingAnswersExits() {
            open([]);
            held();
            tryCompare(Quickshell, "exits", [1], 3500);
            compare(Greetd.calls, ["cancel"]);
        }

        function test_pickDuringTheHoldLaunchesOnce() {
            open([niri, steam]);
            held();
            auth.selectSessionByPath(steam);
            compare(launch(), "start-gamescope-session");
            auth.selectSessionByPath(niri);
            rest();
            wait(200);
            compare(launches().length, 1);
        }

        function test_pickBeforeSigningInDoesNotWait() {
            open([niri, steam]);
            auth.selectSessionByPath(steam);
            compare(launched(), "start-gamescope-session");
            verify(!auth.sessionsReady);
        }

        function test_droppedWhileHeld_data() {
            return [{ tag: "with an error", error: true }, { tag: "without", error: false }];
        }

        function test_droppedWhileHeld(data) {
            open([steam]);
            held();
            if (data.error) Greetd.fail("gone");
            else Greetd.state = GreetdPhase.Inactive;
            verify(!screen.unlocking);
            verify(named("loginDisc").Accessible.name.includes("Try again"));
            found(niri);
            rest();
            wait(200);
            compare(launches(), []);
            tap("loginDisc");
            compare(launched(), "niri-session");
        }

        function test_startsOnNiri_data() {
            return [{ tag: "niri first", paths: [niri, steam] }, { tag: "niri last", paths: [steam, niri] }];
        }

        function test_startsOnNiri(data) {
            ready(data.paths);
            compare(shown(), "Niri");
            compare(launched(), "niri-session");
        }

        function test_choosing() {
            ready([steam, niri]);
            choose("SteamOS (gamescope)");
            compare(shown(), "SteamOS (gamescope)");
            compare(launched(), "start-gamescope-session");
        }

        function test_sameOrderWhicheverCameFirst_data() {
            return test_startsOnNiri_data();
        }

        function test_sameOrderWhicheverCameFirst(data) {
            ready(data.paths);
            tap("sessionButton");
            tryVerify(() => named("session-SteamOS (gamescope)").y > named("session-Niri").y);
        }

        function test_lateFileKeepsTheChoice_data() {
            return [{ tag: "steam", name: "SteamOS (gamescope)" }, { tag: "the default, on purpose", name: "Niri" }];
        }

        function test_lateFileKeepsTheChoice(data) {
            ready([steam, niri]);
            choose(data.name);
            found(dir + "sway.desktop");
            found("/other/share/wayland-sessions/niri.desktop");
            wait(50);
            compare(Greet.GreetdState.sessionList.length, 3);
            compare(shown(), data.name);
        }

        function test_lateFileLeavesTheOpenMenuAlone() {
            ready([niri, steam]);
            tap("sessionButton");
            const row = named("session-SteamOS (gamescope)");
            found(dir + "sway.desktop");
            wait(50);
            compare(named("session-SteamOS (gamescope)"), row);
            tryCompare(named("sessionMenu"), "opacity", 1);
            tap("session-SteamOS (gamescope)");
            compare(shown(), "SteamOS (gamescope)");
        }

        function test_nothingShowsBeforeTheDefaultIsFound() {
            open([steam, dir + "sway.desktop"]);
            wait(400);
            verify(!named("loginSessions").visible);
            found(niri);
            rest();
            tryCompare(named("loginSessions"), "visible", true);
            compare(shown(), "Niri");
        }

        function test_oneSessionIsNoChoice() {
            open([niri, "/other/share/wayland-sessions/niri.desktop"]);
            rest();
            verify(auth.sessionsReady);
            wait(200);
            verify(!named("loginSessions").visible);
            tapAt(1200, 42);
            verify(!named("loginSessions").open);
        }

        function test_lockedWhileLaunching() {
            ready([steam, niri]);
            tap("sessionButton");
            Greetd.succeed();
            verify(!named("loginSessions").open);
            tap("sessionButton");
            verify(!named("loginSessions").open);
            auth.selectSessionByPath(steam);
            found(dir + "sway.desktop");
            wait(200);
            compare(shown(), "Niri");
            compare(Greetd.calls, ["launch niri-session"]);
        }

        function test_failedLaunchCanChooseAgain() {
            ready([steam, niri]);
            compare(launched(), "niri-session");
            Greetd.fail("no");
            choose("SteamOS (gamescope)");
            Greetd.calls = [];
            tap("loginDisc");
            compare(launched(), "start-gamescope-session");
            Greetd.fail("no");
            compare(shown(), "SteamOS (gamescope)");
        }

        function test_fingerprintPromptGoesOn() {
            ready([steam, niri]);
            verify(auth.awaitingExternalAuth);
            choose("SteamOS (gamescope)");
            verify(auth.awaitingExternalAuth);
            compare(Greetd.calls, []);
        }

        function test_passwordPromptAndDraftGoOn() {
            ready([steam, niri]);
            Greetd.authMessage("Password:", false, true, false);
            for (const key of "abc") keyClick(key);
            const keyboard = named("loginKeyboard");
            keyboard.split = true;
            tryCompare(keyboard, "separation", 1);
            tryCompare(keyboard, "opacity", 1);
            choose("SteamOS (gamescope)");
            verify(screen.passwordOpen);
            verify(named("passwordInput").activeFocus);
            compare(named("passwordInput").text, "abc");
            verify(auth.pendingPasswordResponse);
            compare(Greetd.calls, []);
            keyClick(Qt.Key_Return);
            compare(Greetd.calls, ["respond abc"]);
            compare(launched(), "start-gamescope-session");
        }

        function test_tapBesideOnlyClosesTheMenu() {
            ready([steam, niri]);
            tap("sessionButton");
            const other = named("usePassword");
            tapAt(other.x + other.width / 2, other.y + other.height / 2);
            verify(!named("loginSessions").open);
            verify(!screen.passwordOpen);
            compare(shown(), "Niri");
        }

        function test_escapeAndTypingCloseTheMenu() {
            ready([steam, niri]);
            tap("sessionButton");
            keyClick(Qt.Key_Escape);
            verify(!named("loginSessions").open);
            tap("sessionButton");
            keyClick("a");
            verify(!named("loginSessions").open);
            compare(named("passwordInput").text, "a");
        }
    }
}
