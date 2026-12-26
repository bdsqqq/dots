import AppKit

/// Animates the Dock tile from pre-rendered frames (icon/icon.ts). It shows only that
/// work is happening; the badge carries the real queue position, never a fake percentage.
@MainActor final class DockAnimator {
  enum State { case idle, working, done, failed }
  private let frames: [NSImage], idle: NSImage?, done: NSImage?, failed: NSImage?
  private let view = NSImageView()
  private var timer: Timer?
  private var index = 0
  private var settle: DispatchWorkItem?

  init(frameDirectory: URL) {
    let urls = (try? FileManager.default.contentsOfDirectory(at: frameDirectory, includingPropertiesForKeys: nil)) ?? []
    frames = urls.filter { $0.lastPathComponent.hasPrefix("working-") }.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap(NSImage.init(contentsOf:))
    idle = NSImage(contentsOf: frameDirectory.appendingPathComponent("idle.png"))
    done = NSImage(contentsOf: frameDirectory.appendingPathComponent("done.png"))
    failed = NSImage(contentsOf: frameDirectory.appendingPathComponent("failed.png"))
    view.imageScaling = .scaleProportionallyUpOrDown
    NSApp.dockTile.contentView = view
    show(idle)
  }

  private func show(_ image: NSImage?) { view.image = image; NSApp.dockTile.display() }

  func set(_ state: State, badge: String?) {
    settle?.cancel(); settle = nil
    NSApp.dockTile.badgeLabel = badge
    switch state {
    case .working:
      if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion || frames.isEmpty { stopTimer(); show(frames.first ?? idle); return }
      if timer == nil {
        // ~12 fps: slow enough to feel like a device working for an hour, not a spinner.
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 12, repeats: true) { [weak self] _ in
          MainActor.assumeIsolated { self?.tick() }
        }
      }
    case .idle: stopTimer(); show(idle)
    case .done, .failed:
      stopTimer(); show(state == .done ? done : failed)
      if state == .done {
        let work = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.show(self?.idle); NSApp.dockTile.badgeLabel = nil } }
        settle = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 8, execute: work)
      }
    }
  }

  private func tick() { index = (index + 1) % frames.count; show(frames[index]) }
  private func stopTimer() { timer?.invalidate(); timer = nil }
}
