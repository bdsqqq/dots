import Foundation

/// An expected failure of an operation, as the server reported it: `kind` is the class (conflict, denied, …), `code` the reason.
struct OperationFailure: Error, LocalizedError {
  let kind: String, code: String, message: String
  var errorDescription: String? { message }
}
/// The server could not be found or started.
struct ServerUnavailable: Error, LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// Where the server is, for this launch of it. The token changes every time the server starts.
struct ServerConnection: Equatable {
  let pid: Int, port: Int, token: String
  var origin: String { "http://127.0.0.1:\(port)" }
  /// The page, with the key in the fragment: never sent to the server, never logged.
  var pageURL: URL { URL(string: "\(origin)/#token=\(token)")! }
}

/// The app's side of the server. The app is a client like any other: it finds the server, or asks for it to be started,
/// through the same `transcriber start` everything else uses. It never stops the server, and quitting the app does not either.
@MainActor final class ServerClient {
  /// Called with every message of the event stream (a snapshot first, then changes), as decoded JSON.
  var onEvent: (([String: Any]) -> Void)?
  /// Called when a server is found or started, including again after it was lost: the page must be loaded with the new key.
  var onConnected: ((ServerConnection) -> Void)?
  /// Called when the server stops answering. The client keeps trying, starting it again if needed.
  var onDisconnected: (() -> Void)?
  /// Called when the server cannot be started at all, with the reason.
  var onUnavailable: ((String) -> Void)?

  private let executable: URL
  private let session: URLSession
  private(set) var connection: ServerConnection?
  private var connecting: Task<ServerConnection, Error>?
  private var listener: Task<Void, Never>?

  init(executable: URL) {
    self.executable = executable
    let configuration = URLSessionConfiguration.ephemeral
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.httpCookieStorage = nil
    // The stream is quiet for as long as nothing happens; the server sends a keep-alive every 15 s.
    configuration.timeoutIntervalForRequest = 60
    configuration.timeoutIntervalForResource = .infinity
    session = URLSession(configuration: configuration)
  }

  /// Runs `transcriber start --json`: returns the running server, starting one if there is none.
  private nonisolated static func start(_ executable: URL) throws -> ServerConnection {
    let process = Process(), output = Pipe(), errors = Pipe()
    process.executableURL = executable
    process.arguments = ["start", "--json"]
    var environment = ProcessInfo.processInfo.environment
    // Apps opened from Finder get a minimal PATH; the server adds the configured tool directories to this one.
    if environment["TRANSCRIBER_BASE_PATH"] == nil { environment["TRANSCRIBER_BASE_PATH"] = environment["PATH"] }
    process.environment = environment
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = output
    process.standardError = errors
    do { try process.run() } catch { throw ServerUnavailable(message: "Could not run the transcription engine: \(error.localizedDescription)") }
    let data = output.fileHandleForReading.readDataToEndOfFile()
    let complaint = String(data: errors.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    process.waitUntilExit()
    guard process.terminationStatus == 0, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let pid = object["pid"] as? Int, let port = object["port"] as? Int, let token = object["token"] as? String else {
      throw ServerUnavailable(message: complaint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "The transcription server did not start." : complaint.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    return ServerConnection(pid: pid, port: port, token: token)
  }

  /// The current server, found or started once however many callers ask at the same moment.
  @discardableResult func connect(fresh: Bool = false) async throws -> ServerConnection {
    if !fresh, let connection { return connection }
    if let connecting { return try await connecting.value }
    let executable = executable
    let task = Task.detached { try ServerClient.start(executable) }
    connecting = task
    defer { connecting = nil }
    let found = try await task.value
    if found != connection { connection = found; onConnected?(found) }
    return found
  }

  /// Calls one operation and returns its value. An expected failure is thrown as `OperationFailure`; it is never returned as a value.
  @discardableResult func call(_ operation: String, _ input: [String: Any] = [:]) async throws -> Any {
    do { return try await send(operation, input, to: try await connect()) }
    catch is Unreachable {
      // Not delivered, or refused as a stranger (another launch of the server): find the server again and ask once more.
      return try await send(operation, input, to: try await connect(fresh: true))
    }
  }
  private struct Unreachable: Error {}

  private func send(_ operation: String, _ input: [String: Any], to connection: ServerConnection) async throws -> Any {
    var request = URLRequest(url: URL(string: "\(connection.origin)/api/op/\(operation)")!)
    request.httpMethod = "POST"
    request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: input)
    let data: Data, response: URLResponse
    do { (data, response) = try await session.data(for: request) } catch { throw Unreachable() }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 401 { throw Unreachable() }
    let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    // Only a body that says so, with a status that agrees, is an outcome.
    if body?["ok"] as? Bool == true, (200..<300).contains(status) { return body?["value"] ?? NSNull() }
    if let failure = body?["failure"] as? [String: Any] {
      throw OperationFailure(kind: failure["kind"] as? String ?? "unavailable", code: failure["code"] as? String ?? "unexpected", message: failure["message"] as? String ?? "The operation failed.")
    }
    let detail = ((body?["unexpected"] ?? body?["transport"]) as? [String: Any])?["message"] as? String
    throw OperationFailure(kind: "unavailable", code: "unexpected", message: detail ?? "The server answered unexpectedly (\(status)).")
  }

  /// Follows the event stream for as long as the app runs. When the server goes away it is found, or started, again.
  func listen() {
    guard listener == nil else { return }
    listener = Task { [weak self] in
      var wait: UInt64 = 300, first = true
      while !Task.isCancelled {
        guard let self else { return }
        do {
          // After the stream has ended once, what is known about the server is stale: ask again where it is (starting it if it is gone).
          let connection = try await self.connect(fresh: !first)
          first = false
          if try await self.follow(connection) { wait = 300 }
        } catch let error as ServerUnavailable { self.onUnavailable?(error.message) } catch {}
        if Task.isCancelled { return }
        self.onDisconnected?()
        try? await Task.sleep(nanoseconds: wait * 1_000_000)
        wait = min(wait * 2, 5_000)
      }
    }
  }
  func stopListening() { listener?.cancel(); listener = nil }

  /// Reads the stream until it ends. Returns whether anything was received.
  private func follow(_ connection: ServerConnection) async throws -> Bool {
    var request = URLRequest(url: URL(string: "\(connection.origin)/api/events")!)
    request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
    let (bytes, response) = try await session.bytes(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { return false }
    var received = false
    for try await line in bytes.lines where line.hasPrefix("data: ") {
      guard let event = (try? JSONSerialization.jsonObject(with: Data(line.dropFirst(6).utf8))) as? [String: Any] else { continue }
      received = true
      onEvent?(event)
    }
    return received
  }
}
