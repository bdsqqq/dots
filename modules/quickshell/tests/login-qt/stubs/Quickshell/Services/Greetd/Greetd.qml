pragma Singleton
import QtQml

// what quickshell's connection.cpp allows in which state.
QtObject {
    property int state: GreetdPhase.Inactive
    /** all it was asked to do, in order. */
    property var calls: []

    signal authMessage(string message, bool error, bool responseRequired, bool echoResponse)
    signal authFailure(string message)
    signal readyToLaunch
    signal error(string error)

    function called(what: string): void { calls = calls.concat([what]); }
    function createSession(user: string): void {
        if (state !== GreetdPhase.Inactive) return;
        called("create");
        state = GreetdPhase.Authenticating;
    }
    function cancelSession(): void {
        if (state === GreetdPhase.Inactive) return;
        called("cancel");
        state = GreetdPhase.Inactive;
    }
    function respond(response: string): void { called("respond " + response); }
    function launch(command: var, env: var): void {
        if (state !== GreetdPhase.ReadyToLaunch) return called("rejected launch");
        called("launch " + command.join(" "));
        state = GreetdPhase.Launching;
    }
    function succeed(): void {
        if (state !== GreetdPhase.Authenticating) throw new Error("nothing to say yes to");
        state = GreetdPhase.ReadyToLaunch;
        readyToLaunch();
    }
    /** greetd's "error" reply, which ends the session. */
    function fail(what: string): void {
        error(what);
        state = GreetdPhase.Inactive;
    }
}
