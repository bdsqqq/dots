// the session picker by touch, on the real LoginScreen.qml, GreetdController.qml
// and GreetdState.qml; only Quickshell's own types are stubs (stubs/), so the
// test answers for the files and for greetd. needs run.ts.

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

        readonly property string dir: "/run/current-system/sw/share/wayland-sessions/"
        readonly property string niri: dir + "niri.desktop"
        readonly property string steam: dir + "gamescope-wayland.desktop"
        readonly property var contents: ({
            [niri]: "[Desktop Entry]\nName=Niri\nExec=niri-session\n",
            ["/other/niri.desktop"]: "[Desktop Entry]\nName=Niri\nExec=other\n",
            [steam]: "[Desktop Entry]\nName=SteamOS (gamescope)\nExec=start-gamescope-session\n",
            [dir + "sway.desktop"]: "[Desktop Entry]\nName=Sway\nExec=sway\n",
            [dir + "garbage.desktop"]: "\u0000\u0007\ufffd=\n\n[[",
            [dir + "noexec.desktop"]: "[Desktop Entry]\nName=Broken\n",
            [dir + "action.desktop"]: "[Desktop Entry]\nName=Broken\n[Desktop Action steam]\nExec=start-gamescope-session\n"
        })

        property var auth
        property var screen

        function answer(path, text) {
            const file = Quickshell.files.find(f => f.path === path);
            verify(file, path);
            file.answer(text);
        }

        /** the greeter as the launcher starts it, with these files, up to where PAM may say yes. */
        function start(paths) {
            Greetd.state = GreetdPhase.Inactive;
            Greetd.calls = [];
            Greet.GreetdState.resetSessions();
            Greet.GreetdState.clearCredentials();
            Quickshell.exits = [];
            Quickshell.vars.QS_GREETD_SESSIONS = paths.map(path => path + "\n").join("");
            // from when it still remembered, and settings nobody can read.
            Quickshell.contents = { "/mock/settings.json": "{",  "/mock/memory.json": JSON.stringify({ lastSessionId: steam }) };
            for (const path of paths) if (contents[path]) Quickshell.contents[path] = contents[path];
            auth = createTemporaryObject(controllers, stage);
            screen = createTemporaryObject(screens, stage, { controller: auth, model: Greet.GreetdState });
            auth.setUsername("igor");
            answer("/etc/pam.d/greetd", "auth sufficient pam_fprintd.so\nauth required pam_unix.so\n");
        }

        // before the controller it reads.
        function cleanup() {
            screen.destroy();
            wait(0);
        }

        function ready(paths) {
            start(paths);
            waitForRendering(screen);
            Greetd.calls = [];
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

        function test_acceptedAtOnce_data() {
            return test_startsOnNiri_data();
        }

        // no event loop between startup and PAM's yes.
        function test_acceptedAtOnce(data) {
            start(data.paths);
            compare(auth.currentSessionName, "Niri");
            Greetd.succeed();
            compare(launch(), "niri-session");
        }

        function test_unusableFilesAreLeftOut_data() {
            return [{ tag: "missing", path: dir + "missing.desktop" }, { tag: "garbage", path: dir + "garbage.desktop" }, { tag: "no Exec", path: dir + "noexec.desktop" }, { tag: "only an action runs", path: dir + "action.desktop" }];
        }

        function test_unusableFilesAreLeftOut(data) {
            ready([data.path, niri, steam]);
            compare(Greet.GreetdState.sessionList, ["Niri", "SteamOS (gamescope)"]);
            compare(launched(), "niri-session");
        }

        function test_preferredAbsent() {
            ready([steam, dir + "sway.desktop"]);
            compare(shown(), "SteamOS (gamescope)");
            compare(launched(), "start-gamescope-session");
        }

        function test_nothingUsableExits_data() {
            return [{ tag: "none", paths: [] }, { tag: "unusable", paths: [dir + "missing.desktop", dir + "garbage.desktop"] }];
        }

        function test_nothingUsableExits(data) {
            start(data.paths);
            tryCompare(Quickshell, "exits", [1]);
            auth.setPassword("abc");
            auth.startPasswordAuth();
            wait(50);
            compare(Greetd.calls, []);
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

        function test_oneSessionIsNoChoice() {
            ready([niri, "/other/niri.desktop"]);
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
            wait(200);
            compare(shown(), "Niri");
            compare(Greetd.calls, ["launch niri-session"]);
        }

        function test_failedLaunchThenRetry_data() {
            return [{ tag: "default", name: "Niri", command: "niri-session" }, { tag: "picked", name: "SteamOS (gamescope)", command: "start-gamescope-session" }];
        }

        function test_failedLaunchThenRetry(data) {
            ready([steam, niri]);
            if (data.tag === "picked") choose(data.name);
            compare(launched(), data.command);
            Greetd.fail("no");
            verify(!screen.unlocking);
            compare(shown(), data.name);
            Greetd.calls = [];
            tap("loginDisc");
            compare(launched(), data.command);
        }

        function test_failedLaunchCanChooseAgain() {
            ready([steam, niri]);
            launched();
            Greetd.fail("no");
            choose("SteamOS (gamescope)");
            Greetd.calls = [];
            tap("loginDisc");
            compare(launched(), "start-gamescope-session");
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
