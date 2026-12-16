import AppKit
import UniformTypeIdentifiers
import UserNotifications

/// The app is a window onto the transcription server, plus the things only an app can do: the Dock icon, files dropped
/// on it, notifications, the system file panel. It holds no queue and no settings, and it does not own the server:
/// quitting the app leaves the server, and whatever it is transcribing, running.
@main @MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
  static func main() {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
  }

  private(set) var client: ServerClient!
  private(set) var shell: WebShell!
  private(set) var window: NSWindow?
  private(set) var model = QueueModel()
  private var dock: DockAnimator!
  /// Launched by dropping files on the icon, with no window: quits by itself once those files are done.
  private var launchedWithFiles = false
  private var openedFiles = false
  /// Set by the self-test (SelfTest.swift): records what would be shown to the user instead of showing it.
  var recorder: SelfTestRecorder?

  func applicationWillFinishLaunching(_ notification: Notification) {
    let environment = ProcessInfo.processInfo.environment
    if environment["TRANSCRIBER_SHELL_TEST"] != nil { recorder = SelfTestRecorder() }
    // The self-test must not take the user's focus or put an icon in their Dock.
    NSApp.setActivationPolicy(recorder == nil ? .regular : .accessory)
    let resources = Bundle.main.resourceURL!
    client = ServerClient(executable: resources.appendingPathComponent("transcriber"))
    shell = WebShell()
    dock = DockAnimator(frameDirectory: resources.appendingPathComponent("frames"))
    client.onEvent = { [weak self] event in self?.perform(self?.model.apply(event) ?? []) }
    client.onConnected = { [weak self] connection in self?.shell.load(connection) }
    client.onDisconnected = { [weak self] in self?.perform(self?.model.disconnected() ?? []) }
    client.onUnavailable = { [weak self] reason in self?.shell.showUnavailable(reason) }
    shell.onMessage = { [weak self] type, body in self?.pageAsked(type, body) }
    shell.webView.onFiles = { [weak self] urls in self?.add(urls) }
    shell.webView.onDraggingFiles = { [weak self] over in self?.shell.run("window.transcriber?.dragging(\(over))") }
    client.listen()
    buildMenu()
    if recorder == nil { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    // `application(_:open:)` runs before this when launched by a drop; only then stay windowless.
    if !openedFiles { showWindow() }
    if let directory = ProcessInfo.processInfo.environment["TRANSCRIBER_SHELL_TEST"] { runSelfTest(into: directory) }
  }

  // MARK: files

  /// Files dropped on the Dock icon or the Finder icon, or opened with the app. These are real paths.
  func application(_ application: NSApplication, open urls: [URL]) {
    openedFiles = true
    // Assume the files run by themselves until the server says they are waiting for review.
    if window == nil { launchedWithFiles = true }
    add(urls.filter(\.isFileURL))
  }

  /// Adds recordings by path, through the same operation every other client uses.
  func add(_ urls: [URL]) {
    guard !urls.isEmpty else { return }
    Task { @MainActor in
      await shell.flushPage()   // a setting changed a moment ago must apply to these files
      do {
        let added = (try await client.call("queue.add", ["paths": urls.map(\.path)]) as? [Any] ?? []).compactMap(QueueItem.init)
        // Files that wait for a person need somewhere to be seen. Only files that run on their own stay windowless.
        if added.contains(where: { $0.status == "staged" }) { launchedWithFiles = false; showWindow() }
      } catch {
        // Refused (outside the allowed folders, for one): say so where the user is looking.
        if window?.isVisible == true, shell.loaded, let text = String(data: (try? JSONSerialization.data(withJSONObject: [error.localizedDescription])) ?? Data(), encoding: .utf8) {
          shell.run("window.transcriber?.report(\(text)[0])")
        } else { notify("Could not add recordings", error.localizedDescription) }
      }
    }
  }

  @objc func chooseRecordings() {
    showWindow()
    let panel = NSOpenPanel()
    panel.title = "Add Recordings"; panel.prompt = "Add"
    panel.allowsMultipleSelection = true; panel.canChooseDirectories = false
    panel.allowedContentTypes = [.audiovisualContent, .audio, .movie]
    guard let window else { return }
    panel.beginSheetModal(for: window) { [weak self] response in if response == .OK { self?.add(panel.urls) } }
  }

  /// What the page may ask of the app. It names a row, never a path: the app looks the path up in what the server told it.
  func pageAsked(_ type: String, _ body: [String: Any]) {
    switch type {
    case "add": if recorder != nil { recorder?.asked.append("add") } else { chooseRecordings() }
    case "reveal":
      guard let id = body["itemId"] as? String, let item = model.item(id), item.status == "saved", let output = item.output else { return }
      if recorder != nil { recorder?.revealed.append(output) } else { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: output)]) }
    default: break
    }
  }

  // MARK: what the queue's changes mean for the Dock and for notifications

  private func perform(_ effects: [QueueModel.Effect]) {
    for effect in effects {
      switch effect {
      case .dock(let presentation):
        recorder?.dock.append(presentation)
        dock.set(DockAnimator.State(presentation.state), badge: presentation.badge)
      case .notify(let title, let body): notify(title, body)
      case .idle:
        // Launched only to process dropped files: quit once done, after the done state has been visible.
        guard launchedWithFiles, window == nil else { continue }
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
          guard let self, !self.model.isProcessing, self.window == nil else { return }
          NSApp.terminate(nil)
        }
      }
    }
  }

  private func notify(_ title: String, _ body: String) {
    if recorder != nil { recorder?.notifications.append([title, body]); return }
    let content = UNMutableNotificationContent(); content.title = title; content.body = body
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
  }

  // MARK: window

  /// The window is AppKit's: its title bar, its material, its frame. Everything inside it is the page.
  func showWindow() {
    if let window { if recorder == nil { window.makeKeyAndOrderFront(nil); NSApp.activate() }; return }
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 700, height: 520), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    window.contentView = shell.view
    shell.attach(to: window)
    // No title text and no separator: the page's toolbar sits directly under a bare title bar that drags the window.
    window.title = "Transcriber"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.isMovableByWindowBackground = false
    // The page lays itself out down to 300 × 200 (web/tests/layout.e2e.ts); the window allows exactly that below its title bar.
    let titleBar = window.frame.height - window.contentLayoutRect.height
    window.contentMinSize = NSSize(width: 300, height: 200 + titleBar)
    window.isReleasedWhenClosed = false
    window.delegate = self
    // The self-test leaves the user's remembered window frame alone.
    if recorder == nil {
      window.setFrameAutosaveName("Transcriber.main")
      if !window.setFrameUsingName("Transcriber.main") { window.center() }
    }
    self.window = window
    launchedWithFiles = false
    if let connection = client.connection, shell.connection != connection { shell.load(connection) }
    // The self-test's window is real (WebKit only draws in a window on screen) but stays behind everything and takes no focus.
    if recorder == nil { window.makeKeyAndOrderFront(nil); NSApp.activate() } else { window.orderBack(nil) }
  }

  func windowWillClose(_ notification: Notification) {
    guard (notification.object as? NSWindow) === window else { return }
    Task { @MainActor in
      await shell.flushPage()   // an edit still waiting to apply is applied, not dropped
      // While files are being transcribed the app stays, for the Dock icon and the notification when they finish.
      // Otherwise there is nothing left for it to show. Either way the server and the queue are untouched.
      if !model.isProcessing { NSApp.terminate(nil) }
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { showWindow() }
    return true
  }
  /// Quitting never asks and never stops anything: the queue, and the file being transcribed, belong to the server.
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { .terminateNow }
  func applicationWillTerminate(_ notification: Notification) { client.stopListening() }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  /// Transcripts deleted in Finder disappear from the list when the user comes back.
  func applicationDidBecomeActive(_ notification: Notification) { Task { _ = try? await client.call("queue.refresh") } }

  // MARK: menu

  @objc private func openSettings() { showWindow(); shell.openSettings() }
  @objc private func play() { shell.run("document.querySelector('[data-action=\"play\"]:not(:disabled)')?.click()") }
  @objc private func openInBrowser() { if let connection = client.connection { NSWorkspace.shared.open(connection.pageURL) } }
  @objc private func reloadPage() { if let connection = client.connection { shell.load(connection) } }

  private func buildMenu() {
    let main = NSMenu()
    func submenu(_ title: String, _ build: (NSMenu) -> Void) {
      let item = NSMenuItem(); main.addItem(item)
      let menu = NSMenu(title: title); build(menu); item.submenu = menu
    }
    submenu("Transcriber") { menu in
      menu.addItem(withTitle: "About Transcriber", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Settings…", action: #selector(openSettings), keyEquivalent: ",")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Hide Transcriber", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
      let others = menu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
      others.keyEquivalentModifierMask = [.command, .option]
      menu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Quit Transcriber", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    }
    submenu("File") { menu in
      menu.addItem(withTitle: "Add Recordings…", action: #selector(chooseRecordings), keyEquivalent: "o")
      let play = menu.addItem(withTitle: "Play", action: #selector(play), keyEquivalent: "\r")
      play.keyEquivalentModifierMask = [.command]
      menu.addItem(.separator())
      menu.addItem(withTitle: "Open in Browser", action: #selector(openInBrowser), keyEquivalent: "")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    }
    submenu("Edit") { menu in
      menu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
      menu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
      menu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
      menu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
      menu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    }
    submenu("View") { menu in menu.addItem(withTitle: "Reload", action: #selector(reloadPage), keyEquivalent: "r") }
    submenu("Window") { menu in
      menu.addItem(withTitle: "Minimize", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
      menu.addItem(withTitle: "Zoom", action: #selector(NSWindow.zoom(_:)), keyEquivalent: "")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
      NSApp.windowsMenu = menu
    }
    NSApp.mainMenu = main
  }
}

extension DockAnimator.State {
  init(_ state: DockPresentation.State) {
    switch state { case .idle: self = .idle; case .working: self = .working; case .done: self = .done; case .failed: self = .failed }
  }
}
