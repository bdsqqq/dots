import AppKit
import WebKit

/// What the app would have shown the user, kept instead of shown, while it tests itself.
final class SelfTestRecorder {
  var dock: [DockPresentation] = []
  var notifications: [[String]] = []
  var revealed: [String] = []
  var asked: [String] = []
}

/// The app checking its own window, enabled only by TRANSCRIBER_SHELL_TEST=<directory> (see native/tests/shell.e2e.ts).
/// It exists because the window cannot be looked at from outside without Screen Recording permission, and because the
/// parts worth checking are the joins: the page inside the web view, the file path from a drop, the Dock from the stream.
/// It drives the real code paths (the same closures a drop and a menu item call) and writes what happened to report.json.
/// It does not take focus, puts no icon in the Dock, posts no notification and opens no Finder window.
extension AppDelegate {
  func runSelfTest(into directory: String) {
    let environment = ProcessInfo.processInfo.environment
    Task { @MainActor in
      var report: [String: Any] = [:]
      var steps: [String] = []
      @MainActor func wait(_ what: String, seconds: Double = 20, _ condition: @MainActor () async -> Bool) async -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if await condition() { steps.append("ok   " + what); return true }; try? await Task.sleep(nanoseconds: 100_000_000) }
        steps.append("FAIL " + what); return false
      }
      @MainActor func truthy(_ expression: String) async -> Bool { (await shell.value("!!(\(expression))")) as? Bool == true }
      @MainActor func finish() {
        report["steps"] = steps
        report["dock"] = recorder?.dock.map { ["state": $0.state.rawValue, "badge": $0.badge ?? ""] } ?? []
        report["notifications"] = recorder?.notifications ?? []
        report["revealed"] = recorder?.revealed ?? []
        report["asked"] = recorder?.asked ?? []
        try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: URL(fileURLWithPath: directory + "/report.json"))
        NSApp.terminate(nil)
      }
      @MainActor func picture(_ name: String) async {
        // The page as WebKit drew it. The page is transparent in the app, and the window's material cannot be captured
        // without Screen Recording permission, so it is drawn here over the system's plain window colour: an approximation.
        guard let page = try? await shell.webView.takeSnapshot(configuration: nil) else { return }
        let image = NSImage(size: page.size)
        image.lockFocus()
        shell.view.effectiveAppearance.performAsCurrentDrawingAppearance {
          NSColor.windowBackgroundColor.setFill()
          NSRect(origin: .zero, size: page.size).fill()
        }
        page.draw(in: NSRect(origin: .zero, size: page.size))
        image.unlockFocus()
        if let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
          try? png.write(to: URL(fileURLWithPath: "\(directory)/\(name).png"))
        }
      }
      try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)

      // 1. the app found or started the server by itself, and the page from that server is in the window
      guard await wait("the page loaded from the server", { shell.loaded }), await wait("the page rendered its toolbar", { await truthy("document.querySelector('[data-action=\"add\"]')") }) else { return finish() }
      report["connection"] = ["pid": client.connection?.pid ?? 0, "port": client.connection?.port ?? 0]
      report["page"] = await shell.value("""
        ({ inApp: document.documentElement.classList.contains('in-app'), hasShell: !!window.webkit?.messageHandlers?.transcriber,
           hash: location.hash, origin: location.origin, rows: document.querySelectorAll('.row').length,
           bodyBackground: getComputedStyle(document.body).backgroundColor, empty: !!document.querySelector('[data-slot=\"empty\"]'),
           width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth })
        """) ?? NSNull()
      report["window"] = ["minWidth": window?.contentMinSize.width ?? 0, "titleHidden": window?.titleVisibility == .hidden, "transparentTitlebar": window?.titlebarAppearsTransparent ?? false,
                          "material": String(describing: type(of: shell.view)), "pageBelowTitlebar": shell.webView.frame.height < (window?.contentView?.frame.height ?? 0),
                          "acceptsFileDrops": shell.webView.registeredDraggedTypes.contains(.fileURL), "appearance": shell.view.effectiveAppearance.name.rawValue]
      await picture("1-empty")

      // 2. the page asks the app for the file panel; a page cannot open one that returns paths
      _ = await shell.value("window.transcriber.add()")
      _ = await wait("the page's Add button reached the app", seconds: 5) { recorder?.asked == ["add"] }

      // 3. a file dropped on the window: the same closure a real drop calls, with a real path
      // Stay open, doing nothing more, so the test outside can take the server away and watch the app recover.
      if environment["TRANSCRIBER_SHELL_TEST_HOLD"] != nil { return }
      guard let file = environment["TRANSCRIBER_TEST_FILE"], !file.isEmpty else { return finish() }
      shell.webView.onDraggingFiles?(true)
      _ = await wait("dragging files over the window shows the drop target in the page", seconds: 5) { await truthy("document.querySelector('[data-slot=\"drop-hint\"]')") }
      shell.webView.onDraggingFiles?(false)
      shell.webView.onFiles?([URL(fileURLWithPath: file)])
      _ = await wait("the dropped file is in the queue, waiting", { model.reviewCount == 1 })
      _ = await wait("the page shows it", { await truthy("document.querySelectorAll('.row[data-status=\"staged\"]').length === 1") })
      report["afterDrop"] = ["path": model.items.first?.path ?? "", "status": model.items.first?.status ?? "", "dock": ["state": recorder?.dock.last?.state.rawValue ?? "", "badge": recorder?.dock.last?.badge ?? ""]]
      // a file dropped on the Dock icon arrives through the application delegate, also as a real path
      if let second = environment["TRANSCRIBER_TEST_FILE_2"], !second.isEmpty {
        application(NSApp, open: [URL(fileURLWithPath: second)])
        _ = await wait("a file dropped on the Dock icon is in the queue too", { model.reviewCount == 2 })
        report["afterDockDrop"] = ["paths": model.items.map(\.path), "badge": recorder?.dock.last?.badge ?? ""]
      }
      // a file outside the allowed folders is refused, and the page says so
      shell.webView.onFiles?([URL(fileURLWithPath: "/etc/hosts")])
      _ = await wait("a refused file is reported in the page", seconds: 8) { await truthy("[...document.querySelectorAll('[data-slot=\"banner\"]')].some(b => b.textContent.includes('outside the allowed folders'))") }

      // 4. Settings from the menu opens the page's settings
      NSApp.sendAction(NSSelectorFromString("openSettings"), to: self, from: nil)
      _ = await wait("the Settings menu item opens the page's settings", seconds: 8) { await truthy("document.querySelector('dialog[open] .settings')") }
      await picture("2-settings")
      _ = await shell.value("document.querySelector('[data-action=\"close-settings\"]').click()")

      // 5. Play from the menu: the file is transcribed by the server; the Dock and the notification follow the event stream
      NSApp.sendAction(NSSelectorFromString("play"), to: self, from: nil)
      _ = await wait("the files were transcribed", seconds: 60) { !model.items.isEmpty && model.items.allSatisfy { $0.status == "saved" } }
      _ = await wait("the queue going idle was announced", seconds: 10) { recorder?.notifications.contains { $0.first == "Transcription finished" } == true }
      _ = await wait("the page shows them saved", { await truthy("document.querySelectorAll('.row[data-status=\"saved\"]').length === \(model.items.count)") })
      _ = await shell.value("document.querySelectorAll('[data-slot=\"banner\"] [aria-label=\"Dismiss\"]').forEach(b => b.click())")
      await picture("3-saved")

      // 6. the page names a row to show in Finder; the app resolves the path itself
      _ = await shell.value("document.querySelector('.row[data-status=\"saved\"] .detail.link').click()")
      _ = await wait("the page's reveal reached the app", seconds: 5) { recorder?.revealed.isEmpty == false }
      _ = await shell.value("window.webkit.messageHandlers.transcriber.postMessage({ type: 'reveal', itemId: '/etc/passwd' })")
      report["item"] = ["status": model.items.first?.status ?? "", "output": model.items.first?.output ?? ""]

      // 7. the window at its smallest size still lays out
      if let window {
        window.setContentSize(window.contentMinSize)
        try? await Task.sleep(nanoseconds: 600_000_000)
        report["smallest"] = await shell.value("({ width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth, add: !!document.querySelector('[data-action=\"add\"]')?.offsetWidth, play: !!document.querySelector('[data-action=\"play\"]')?.offsetWidth })") ?? NSNull()
        await picture("4-smallest")
      }
      finish()
    }
  }
}
