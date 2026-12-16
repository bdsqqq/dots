import AppKit
import WebKit

/// A web view that takes file drops itself. A page is never told where a dropped file is stored; the app is,
/// and transcripts are written beside the recording, so the real path is what is needed.
final class DropWebView: WKWebView {
  var onFiles: (([URL]) -> Void)?
  var onDraggingFiles: ((Bool) -> Void)?
  private var handling = false

  private func files(_ sender: NSDraggingInfo) -> [URL] {
    (sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
  }
  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    handling = !files(sender).isEmpty
    guard handling else { return super.draggingEntered(sender) }
    onDraggingFiles?(true)
    return .copy
  }
  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { handling ? .copy : super.draggingUpdated(sender) }
  override func draggingExited(_ sender: NSDraggingInfo?) {
    guard handling else { return super.draggingExited(sender) }
    handling = false; onDraggingFiles?(false)
  }
  override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { handling ? true : super.prepareForDragOperation(sender) }
  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    guard handling else { return super.performDragOperation(sender) }
    handling = false; onDraggingFiles?(false)
    onFiles?(files(sender))
    return true
  }
  override func concludeDragOperation(_ sender: NSDraggingInfo?) { if !handling { super.concludeDragOperation(sender) } }
}

/// The window's content: the server's page in a web view, over the window's own material.
/// The page is the whole interface. This adds only what a page cannot do: real paths for dropped files, Finder, the file panel.
@MainActor final class WebShell: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  let view = NSVisualEffectView()
  let webView: DropWebView
  /// The page asked for something only the app can do: `add` (choose recordings) or `reveal` (show a row's transcript).
  var onMessage: ((_ type: String, _ body: [String: Any]) -> Void)?
  private(set) var connection: ServerConnection?
  private(set) var loaded = false
  private var wantsSettings = false

  override init() {
    let configuration = WKWebViewConfiguration()
    // Nothing of the page is kept between launches: no cache to go stale, no stored key.
    configuration.websiteDataStore = .nonPersistent()
    configuration.suppressesIncrementalRendering = true
    webView = DropWebView(frame: .zero, configuration: configuration)
    super.init()
    configuration.userContentController.add(self, name: "transcriber")
    webView.navigationDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.allowsMagnification = false
    // The page paints no background inside the app, so the window's material shows through it.
    webView.setValue(false, forKey: "drawsBackground")
    webView.underPageBackgroundColor = .clear
    webView.registerForDraggedTypes([.fileURL])
    webView.setAccessibilityLabel("Transcriber")
    #if DEBUG
    webView.isInspectable = true
    #endif

    view.material = .underWindowBackground
    view.blendingMode = .behindWindow
    view.state = .followsWindowActiveState
    webView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(webView)
  }

  /// Pins the page below the title bar, which stays the window's own: it drags the window and holds the traffic lights.
  func attach(to window: NSWindow) {
    guard let guide = window.contentLayoutGuide as? NSLayoutGuide else { return }
    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: guide.topAnchor), webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      webView.leadingAnchor.constraint(equalTo: view.leadingAnchor), webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
    ])
  }

  /// Loads the page from this launch of the server. Called again whenever the server was restarted: its key changed.
  func load(_ connection: ServerConnection) {
    self.connection = connection
    loaded = false
    var address = connection.pageURL.absoluteString
    if wantsSettings { address += "&settings"; wantsSettings = false }
    webView.load(URLRequest(url: URL(string: address)!, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData))
  }

  /// Shown instead of the page while there is no server to load it from.
  func showUnavailable(_ reason: String) {
    connection = nil; loaded = false
    let escaped = reason.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
    webView.loadHTMLString("""
      <!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
      <body style="font:13px/1.45 system-ui;margin:0;height:100vh;display:grid;place-items:center;text-align:center;background:transparent">
      <div style="max-width:34em;padding:24px"><h2 style="font-size:17px">The transcription server is not running</h2>
      <p style="opacity:.7">Transcriber keeps trying to start it. Nothing in the queue is lost: it is kept on disk.</p>
      <pre style="white-space:pre-wrap;text-align:left;opacity:.7;font-size:11px">\(escaped)</pre></div>
      """, baseURL: nil)
  }

  func openSettings() {
    if loaded { webView.evaluateJavaScript("window.transcriber?.openSettings()") } else { wantsSettings = true }
  }
  func run(_ script: String) { if loaded { webView.evaluateJavaScript(script) } }

  /// Asks the page to apply edits it is still holding (a setting or a name typed a moment ago), so files added next see them.
  func flushPage() async {
    guard loaded else { return }
    await withTaskGroup(of: Void.self) { group in
      group.addTask { @MainActor in _ = try? await self.webView.callAsyncJavaScript("return await window.transcriber?.flush?.()", contentWorld: .page) }
      // A page that does not answer must not hold up the files.
      group.addTask { try? await Task.sleep(nanoseconds: 2_000_000_000) }
      await group.next(); group.cancelAll()
    }
  }

  /// Evaluates an expression in the page and returns its JSON-compatible value (used by the self-test).
  func value(_ expression: String) async -> Any? {
    try? await webView.callAsyncJavaScript("return (\(expression))", contentWorld: .page)
  }

  // MARK: WKNavigationDelegate
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded = connection != nil }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loaded = false }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { loaded = false }
  /// The window shows the server's page and nothing else. Any other link opens in the browser.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    if url.scheme == "about" { return decisionHandler(.allow) }
    if let connection, url.scheme == "http", url.host == "127.0.0.1", url.port == connection.port { return decisionHandler(.allow) }
    if action.navigationType == .linkActivated, url.scheme == "https" || url.scheme == "http" { NSWorkspace.shared.open(url) }
    decisionHandler(.cancel)
  }
  /// The web content process died (memory pressure, a crash): load the page again rather than leave a blank window.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if let connection { load(connection) } }

  // MARK: WKScriptMessageHandler
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    // Only the server's own page, in the main frame, may ask the app for anything.
    let origin = message.frameInfo.securityOrigin
    guard message.frameInfo.isMainFrame, let connection, origin.host == "127.0.0.1", origin.port == connection.port,
          let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    onMessage?(type, body)
  }
}
