import Foundation

/// What the app needs to know about a file in the queue. The server (core/contract.ts) is the source; this is a reader's view.
struct QueueItem: Equatable {
  let id: String
  let path: String
  let name: String
  /// staged (waiting for the user), queued, processing, saved, failed, cancelled.
  let status: String
  let output: String?
  let error: String?

  init?(_ json: Any?) {
    guard let object = json as? [String: Any], let id = object["id"] as? String, let status = object["status"] as? String else { return nil }
    self.id = id; self.status = status
    path = object["path"] as? String ?? ""
    name = object["name"] as? String ?? (path as NSString).lastPathComponent
    output = object["output"] as? String
    error = object["error"] as? String
  }
  var isFinished: Bool { status == "saved" || status == "failed" || status == "cancelled" }
}

/// What the Dock icon should show. The badge is the real position in the queue, never a percentage.
struct DockPresentation: Equatable {
  enum State: String { case idle, working, done, failed }
  var state: State
  var badge: String?
}

/// The queue as the event stream describes it, and what follows from each change for the parts only an app has:
/// the Dock icon and notifications. No AppKit here, so it can be tested without a window.
struct QueueModel {
  enum Effect: Equatable {
    case dock(DockPresentation)
    case notify(title: String, body: String)
    /// The queue has nothing left to do by itself (files waiting for the user do not count).
    case idle
  }

  private(set) var items: [QueueItem] = []
  /// Counted from the moment work started until the queue went idle: the "2/4" on the Dock is a position within that run.
  private var saved = 0, failed = 0, cancelled = 0

  var isProcessing: Bool { items.contains { $0.status == "queued" || $0.status == "processing" } }
  var reviewCount: Int { items.filter { $0.status == "staged" }.count }
  func item(_ id: String) -> QueueItem? { items.first { $0.id == id } }

  private var working: DockPresentation {
    let done = saved + failed + cancelled
    let total = done + items.filter { $0.status == "queued" || $0.status == "processing" }.count
    return DockPresentation(state: .working, badge: "\(min(done + 1, total))/\(total)")
  }
  /// Nothing is running: quiet, with the number of files waiting for the user if there are any.
  private var resting: DockPresentation { DockPresentation(state: .idle, badge: reviewCount > 0 ? "\(reviewCount)" : nil) }

  /// Applies one message of the event stream (`snapshot`, `item`, `removed`, `idle`; others are ignored).
  mutating func apply(_ event: [String: Any]) -> [Effect] {
    switch event["type"] as? String {
    case "snapshot":
      // What is true now, whatever happened while nobody was listening: nothing here is news, so nothing is announced.
      items = (event["items"] as? [Any] ?? []).compactMap(QueueItem.init)
      saved = 0; failed = 0; cancelled = 0
      return [.dock(isProcessing ? working : resting)]
    case "item":
      guard let item = QueueItem(event["item"]) else { return [] }
      let before = self.item(item.id)
      if let index = items.firstIndex(where: { $0.id == item.id }) { items[index] = item } else { items.append(item) }
      var effects: [Effect] = []
      // Only a change INTO a finished state counts; a row that was already finished is not counted again.
      if item.isFinished, before?.status != item.status, before != nil || item.status == "failed" {
        switch item.status {
        case "saved": saved += 1
        case "cancelled": if before?.status == "processing" || before?.status == "queued" { cancelled += 1 }
        default:
          failed += 1
          effects.append(.notify(title: "Couldn't transcribe \(item.name)", body: item.error ?? ""))
        }
      }
      effects.append(.dock(isProcessing ? working : resting))
      return effects
    case "removed":
      let ids = Set(event["ids"] as? [String] ?? [])
      items.removeAll { ids.contains($0.id) }
      return [.dock(isProcessing ? working : resting)]
    case "idle":
      defer { saved = 0; failed = 0; cancelled = 0 }
      let completed = saved + failed
      guard completed + cancelled > 0 else { return [.dock(resting), .idle] }
      let summary = [saved > 0 ? "\(saved) saved" : nil, failed > 0 ? "\(failed) failed" : nil, cancelled > 0 ? "\(cancelled) cancelled" : nil].compactMap { $0 }.joined(separator: ", ")
      // Cancelling everything is not a result worth celebrating: go quiet instead of showing the green LED.
      let dock = failed > 0 ? DockPresentation(state: .failed, badge: "!") : completed > 0 ? DockPresentation(state: .done, badge: nil) : resting
      return [.dock(dock), .notify(title: completed > 0 ? "Transcription finished" : "Transcription cancelled", body: summary), .idle]
    default: return []
    }
  }

  /// The connection to the server was lost: nothing is known to be running.
  mutating func disconnected() -> [Effect] { [.dock(DockPresentation(state: .idle, badge: nil))] }
}
