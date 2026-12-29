pragma Singleton
import QtQml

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
        called("create");
        state = GreetdPhase.Authenticating;
    }
    function cancelSession(): void {
        called("cancel");
        state = GreetdPhase.Inactive;
    }
    function respond(response: string): void { called("respond " + response); }
    function launch(command: var, env: var): void {
        called("launch " + command.join(" "));
        state = GreetdPhase.Launching;
    }
    function succeed(): void {
        state = GreetdPhase.ReadyToLaunch;
        readyToLaunch();
    }
}
