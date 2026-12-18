// Ported from t3code (MIT): apps/mobile/modules/t3-native-controls/ios/T3NativePresentation.swift at 9fee7d719e (source registry, source view and share sheet; the context sheet view is dropped).
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

import ExpoModulesCore
import UIKit

/// Thumbnails JS wrapped in `PresentationSource`, by identifier: viewers open from and close into them.
final class TaskflowPresentationSources {
  private class Entry {
    weak var view: UIView?
    init(_ view: UIView) { self.view = view }
  }

  /// The same file embedded twice registers twice; removing one copy keeps the other.
  private var entries: [String: [Entry]] = [:]

  func register(_ view: UIView, identifier: String) {
    var list = (entries[identifier] ?? []).filter { $0.view != nil && $0.view !== view }
    list.append(Entry(view))
    entries[identifier] = list
  }

  func remove(_ view: UIView, identifier: String) {
    let list = (entries[identifier] ?? []).filter { $0.view != nil && $0.view !== view }
    entries[identifier] = list.isEmpty ? nil : list
  }

  func view(for identifier: String) -> UIView? {
    let views = (entries[identifier] ?? []).compactMap(\.view)
    // Prefer an on-screen copy, the latest first; use the child bounds, not the wrapper's stretched ones.
    let source = views.last(where: { view in
      guard let window = view.window else { return false }
      return window.bounds.intersects(view.convert(view.bounds, to: window))
    }) ?? views.last
    return source?.subviews.first
  }
}

final class TaskflowPresentationSourceView: ExpoView {
  weak var sources: TaskflowPresentationSources?
  var identifier = "" {
    didSet {
      sources?.remove(self, identifier: oldValue)
      if !identifier.isEmpty { sources?.register(self, identifier: identifier) }
    }
  }

  deinit {
    sources?.remove(self, identifier: identifier)
  }
}

func presentFileShare(
  url: URL,
  title: String,
  source: UIView?,
  presenter: UIViewController,
  promise: Promise
) throws {
  guard url.isFileURL, FileManager.default.isReadableFile(atPath: url.path) else {
    throw NSError(
      domain: "TaskflowPresentation",
      code: 1,
      userInfo: [NSLocalizedDescriptionKey: "The file is no longer available."]
    )
  }

  guard let origin = source ?? presenter.view else {
    throw NSError(
      domain: "TaskflowPresentation",
      code: 2,
      userInfo: [NSLocalizedDescriptionKey: "The presenting screen is no longer open."]
    )
  }

  let shared = namedShareFile(url, title: title)
  let activity = UIActivityViewController(activityItems: [shared.url], applicationActivities: nil)
  activity.title = title
  activity.overrideUserInterfaceStyle = source?.traitCollection.userInterfaceStyle
    ?? presenter.traitCollection.userInterfaceStyle
  activity.completionWithItemsHandler = { _, _, _, _ in
    shared.cleanup()
    promise.resolve(nil)
  }
  if presenter.traitCollection.userInterfaceIdiom == .pad {
    activity.popoverPresentationController?.sourceView = origin
    activity.popoverPresentationController?.sourceRect = source?.bounds
      ?? CGRect(x: origin.bounds.midX, y: origin.bounds.midY, width: 1, height: 1)
  } else {
    // Let UIKit adapt the remote share scene to the phone, not an anchored popover.
    activity.modalPresentationStyle = .automatic
  }
  presenter.present(activity, animated: true)
}

/// A file to share under its display name. Borrowed cache files are named after their cache key, so
/// the file is hard-linked (copied if linking fails) under `title` into a temp directory of its own;
/// `cleanup` deletes that directory once the share sheet is done. The file's own extension wins over
/// the title's (a rasterised SVG is a PNG).
func namedShareFile(_ url: URL, title: String) -> (url: URL, cleanup: () -> Void) {
  guard url.isFileURL else { return (url, {}) }
  let name = shareFileName(title: title, fileExtension: url.pathExtension)
  guard url.lastPathComponent != name else { return (url, {}) }
  let manager = FileManager.default
  let directory = manager.temporaryDirectory.appendingPathComponent("taskflow-share-\(UUID().uuidString)")
  let target = directory.appendingPathComponent(name)
  do {
    try manager.createDirectory(at: directory, withIntermediateDirectories: true)
    do {
      try manager.linkItem(at: url, to: target)
    } catch {
      try manager.copyItem(at: url, to: target)
    }
    return (target, { try? manager.removeItem(at: directory) })
  } catch {
    try? manager.removeItem(at: directory)
    return (url, {})
  }
}

private func shareFileName(title: String, fileExtension: String) -> String {
  let base = URL(fileURLWithPath: title).lastPathComponent as NSString
  var stem = base.deletingPathExtension.components(separatedBy: .controlCharacters).joined(separator: "_")
  while stem.utf8.count > 100 { stem.removeLast() }
  if stem.isEmpty || stem == "/" { stem = "Image" }
  let ext = fileExtension.isEmpty ? base.pathExtension : fileExtension
  return ext.isEmpty ? stem : "\(stem).\(ext)"
}
