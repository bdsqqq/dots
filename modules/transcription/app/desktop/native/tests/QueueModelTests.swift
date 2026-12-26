// The Dock icon and notifications are decided from the event stream by QueueModel alone: no window, no server, no AppKit.
// build: swiftc -parse-as-library native/QueueModel.swift native/tests/QueueModelTests.swift -o build/tests/QueueModelTests
import Foundation

@main struct QueueModelTests {
  static func main() {
    var failures = 0
    func expect<T: Equatable>(_ got: T, _ want: T, _ what: String) { if got == want { print("ok  ", what) } else { failures += 1; print("FAIL", what, "\n     got ", got, "\n     want", want) } }
    func item(_ id: String, _ status: String, error: String? = nil, output: String? = nil) -> [String: Any] {
      var object: [String: Any] = ["id": id, "path": "/r/\(id).mkv", "name": "\(id).mkv", "status": status, "queuedAt": "t"]
      if let error { object["error"] = error }; if let output { object["output"] = output }
      return object
    }
    func change(_ id: String, _ status: String, error: String? = nil, output: String? = nil) -> [String: Any] { ["type": "item", "revision": 1, "item": item(id, status, error: error, output: output)] }
    func dock(_ state: DockPresentation.State, _ badge: String? = nil) -> QueueModel.Effect { .dock(DockPresentation(state: state, badge: badge)) }

    // a snapshot is what is true now: it announces nothing, whatever it contains
    var model = QueueModel()
    expect(model.apply(["type": "snapshot", "items": [item("old", "saved", output: "/r/old.md"), item("bad", "failed", error: "x")]]), [dock(.idle)], "a snapshot of finished files is quiet: no notification, no badge")
    expect(model.apply(["type": "snapshot", "items": [item("a", "staged"), item("b", "staged")]]), [dock(.idle, "2")], "files waiting for the user: a quiet count, no animation")
    expect(model.reviewCount, 2, "waiting files are counted")
    expect(model.isProcessing, false, "waiting for the user is not processing")
    expect(model.apply(["type": "snapshot", "items": [item("a", "processing"), item("b", "queued"), item("c", "staged")]]), [dock(.working, "1/2")], "opened while a file runs: working, at the real position")

    // a run of three: the badge is the position in the run; a failure is announced at once, the summary at the end
    model = QueueModel()
    _ = model.apply(["type": "snapshot", "items": []])
    expect(model.apply(change("a", "staged")), [dock(.idle, "1")], "a dropped file waits")
    expect(model.apply(change("a", "queued")), [dock(.working, "1/1")], "approved: working")
    _ = model.apply(change("b", "queued")); _ = model.apply(change("c", "queued"))
    expect(model.apply(change("a", "processing")), [dock(.working, "1/3")], "first of three")
    expect(model.apply(change("a", "processing")), [dock(.working, "1/3")], "a progress step changes nothing")
    expect(model.apply(change("a", "saved", output: "/r/a.md")), [dock(.working, "2/3")], "one saved: second of three")
    expect(model.apply(change("b", "processing")), [dock(.working, "2/3")], "second running")
    expect(model.apply(change("b", "failed", error: "No audio track 2")), [.notify(title: "Couldn't transcribe b.mkv", body: "No audio track 2"), dock(.working, "3/3")], "a failure is announced when it happens, and the queue goes on")
    expect(model.apply(change("b", "failed", error: "No audio track 2")), [dock(.working, "3/3")], "the same failure seen again is not announced twice")
    _ = model.apply(change("c", "processing"))
    expect(model.apply(change("c", "saved", output: "/r/c.md")), [dock(.idle)], "nothing left to do")
    expect(model.apply(["type": "idle"]), [dock(.failed, "!"), .notify(title: "Transcription finished", body: "2 saved, 1 failed"), .idle], "the run is summarized once, and a failure marks the icon")
    expect(model.apply(["type": "idle"]), [dock(.idle), .idle], "a second idle has nothing to say")

    // all saved: the green LED
    model = QueueModel(); _ = model.apply(["type": "snapshot", "items": [item("a", "queued")]])
    _ = model.apply(change("a", "processing")); _ = model.apply(change("a", "saved", output: "/r/a.md"))
    expect(model.apply(["type": "idle"]), [dock(.done), .notify(title: "Transcription finished", body: "1 saved"), .idle], "all saved: done")

    // cancelling everything is not a result worth celebrating
    model = QueueModel(); _ = model.apply(["type": "snapshot", "items": [item("a", "processing"), item("b", "queued"), item("s", "staged")]])
    _ = model.apply(change("b", "cancelled")); _ = model.apply(change("s", "cancelled")); _ = model.apply(change("a", "cancelled"))
    expect(model.apply(["type": "idle"]), [dock(.idle), .notify(title: "Transcription cancelled", body: "2 cancelled"), .idle], "cancelled: quiet icon, and a file that was only waiting for review is not counted as work")

    // removal, unknown messages, and losing the server
    model = QueueModel(); _ = model.apply(["type": "snapshot", "items": [item("a", "staged"), item("b", "saved", output: "/r/b.md")]])
    expect(model.item("b")?.output, "/r/b.md", "a row's transcript path is known to the app (for Show in Finder)")
    expect(model.item("/etc/passwd")?.output, nil, "only rows the server named can be looked up")
    expect(model.apply(["type": "removed", "ids": ["b"]]), [dock(.idle, "1")], "a removed row leaves")
    expect(model.item("b") == nil, true, "and is forgotten")
    expect(model.apply(["type": "config", "config": [:]]), [], "settings changes mean nothing to the Dock")
    expect(model.apply(["type": "item", "item": ["nonsense": true]]), [], "a malformed message is ignored, not guessed at")
    expect(model.disconnected(), [dock(.idle)], "with no server, nothing is claimed to be running")
    // a file interrupted by a restart arrives in a snapshot as failed: it is shown by the page, and not announced as news
    model = QueueModel()
    expect(model.apply(["type": "snapshot", "items": [item("a", "failed", error: "The server stopped while this file was being transcribed.")]]), [dock(.idle)], "an interrupted file after a restart is not announced again")

    if failures > 0 { print("\(failures) FAILED"); exit(1) }
    print("PASS queue model")
  }
}
