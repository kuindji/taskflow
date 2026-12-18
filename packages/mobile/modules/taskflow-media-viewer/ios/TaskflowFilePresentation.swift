// Ported from t3code (MIT): apps/mobile/modules/t3-native-controls/ios/T3NativeFilePresentation.swift at 9fee7d719e (file URLs are borrowed in place, files carry ownership, downloads stop past 50 MiB).
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

import ImageIO
import QuickLook
import UIKit
import UniformTypeIdentifiers

/// A file a viewer shows. `owned` files were written by Swift into its own temp directory and are
/// deleted with that directory; borrowed ones (the app's media cache, a picker file) belong to JS,
/// which holds a lease on them until the viewer reports it finished, and are never deleted here.
struct PreparedFile: Equatable {
  let url: URL
  let owned: Bool

  /// Deletes the file's own temp directory; a borrowed file is left alone.
  func remove() {
    guard owned else { return }
    try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
  }
}

/// Downloads stop once this many bytes have arrived, whatever Content-Length said.
let maxPreviewDownloadBytes: Int64 = 50 * 1024 * 1024

enum PreviewFileError: LocalizedError {
  case tooLarge

  var errorDescription: String? { "Too large to preview." }
}

/// One http(s) download that cancels itself as soon as more than `limit` bytes are written.
/// Cancelling the awaiting task cancels the transfer.
private final class BoundedDownload: NSObject, URLSessionDownloadDelegate {
  private let destination: URL
  private let limit: Int64
  private let lock = NSLock()
  private var continuation: CheckedContinuation<String?, Error>?
  private var task: URLSessionDownloadTask?
  private var cancelled = false
  private var failure: Error?
  private var mimeType: String?

  private init(destination: URL, limit: Int64) {
    self.destination = destination
    self.limit = limit
  }

  /// Writes the body of `url` to `destination`, returning the MIME type the server declared.
  static func run(_ url: URL, to destination: URL, limit: Int64) async throws -> String? {
    let download = BoundedDownload(destination: destination, limit: limit)
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        download.start(url, continuation: continuation)
      }
    } onCancel: {
      download.cancel()
    }
  }

  private func start(_ url: URL, continuation: CheckedContinuation<String?, Error>) {
    let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    let task = session.downloadTask(with: url)
    let alreadyCancelled = lock.withLock {
      self.continuation = continuation
      self.task = task
      return cancelled
    }
    if alreadyCancelled {
      session.invalidateAndCancel()
      resume(.failure(CancellationError()))
      return
    }
    task.resume()
    // The session keeps its delegate until it is invalidated; this lets it go once the task ends.
    session.finishTasksAndInvalidate()
  }

  private func cancel() {
    let task = lock.withLock {
      cancelled = true
      return self.task
    }
    task?.cancel()
  }

  private func resume(_ result: Result<String?, Error>) {
    let continuation = lock.withLock {
      let continuation = self.continuation
      self.continuation = nil
      return continuation
    }
    continuation?.resume(with: result)
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    guard totalBytesWritten > limit else { return }
    lock.withLock { if failure == nil { failure = PreviewFileError.tooLarge } }
    downloadTask.cancel()
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    // The temporary file is gone once this returns, so it moves now.
    let outcome: Error?
    if downloadTask.countOfBytesReceived > limit {
      outcome = PreviewFileError.tooLarge
    } else if let response = downloadTask.response as? HTTPURLResponse, (200..<300).contains(response.statusCode) {
      do {
        try FileManager.default.moveItem(at: location, to: destination)
        mimeType = response.mimeType
        outcome = nil
      } catch {
        outcome = error
      }
    } else {
      outcome = URLError(.badServerResponse)
    }
    if let outcome { lock.withLock { if failure == nil { failure = outcome } } }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let (failure, cancelled) = lock.withLock { (self.failure, self.cancelled) }
    if let failure {
      resume(.failure(failure))
    } else if cancelled {
      resume(.failure(CancellationError()))
    } else if let error {
      resume(.failure(error))
    } else {
      resume(.success(mimeType))
    }
  }
}

private final class FilePreviewItem: NSObject, QLPreviewItem {
  var previewItemURL: URL?
  var previewItemTitle: String?
}

private final class FilePreviewController: QLPreviewController {
  var onAppear: (() -> Void)?
  var onDismiss: (() -> Void)?

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    onAppear?()
  }

  // Quick Look's own didDismiss callback can lag well behind the screen being tappable again,
  // so a tap on the thumbnail in that gap would land while JS still thinks the viewer is open.
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed { onDismiss?() }
  }
}

/// A load faster than this zooms straight from the thumbnail without a spinner.
private let spinnerDelayNanoseconds: UInt64 = 250_000_000

/// Quick Look for PDFs and documents; images open in TaskflowImageViewer.
final class TaskflowFilePresentation: NSObject, QLPreviewControllerDataSource,
  QLPreviewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  let identifier: String
  private var controller: FilePreviewController?
  private let completion: (Error?) -> Void
  private let onFinish: () -> Void
  private weak var sources: TaskflowPresentationSources?
  private let sourceIdentifier: String
  private var file: PreparedFile?
  private var item: FilePreviewItem?
  private var download: Task<Void, Never>?
  private var spinnerDelay: Task<Void, Never>?
  private var spinner: UIView?
  private var openError: Error?
  private var dismissRequested = false
  private var finished = false

  init(identifier: String, sources: TaskflowPresentationSources, sourceIdentifier: String,
       onFinish: @escaping () -> Void, completion: @escaping (Error?) -> Void) {
    self.identifier = identifier
    self.sources = sources
    self.sourceIdentifier = sourceIdentifier
    self.onFinish = onFinish
    self.completion = completion
    super.init()
  }

  /// Downloads the file before presenting so Quick Look can refuse a format the caller should share instead.
  func present(url: URL, title: String, from presenter: UIViewController) {
    spinnerDelay = Task { @MainActor [self] in
      try? await Task.sleep(nanoseconds: spinnerDelayNanoseconds)
      guard !Task.isCancelled else { return }
      showSpinner()
    }
    download = Task { @MainActor [self] in
      let result: Result<PreparedFile, Error>
      do {
        result = .success(try await Self.prepareFile(url: url, title: title))
      } catch {
        result = .failure(error)
      }
      download = nil
      settle(result, title: title, presenter: presenter)
    }
  }

  private func settle(_ result: Result<PreparedFile, Error>, title: String, presenter: UIViewController) {
    guard !finished, controller == nil, !dismissRequested else {
      if case .success(let file) = result { file.remove() }
      return
    }
    switch result {
    case .success(let file):
      // Quick Look knows which formats it renders; refuse before presenting so the caller
      // can fall back instead of showing an "unsupported format" page.
      guard QLPreviewController.canPreview(file.url as NSURL) else {
        file.remove()
        openError = NSError(
          domain: "TaskflowPresentation",
          code: 3,
          userInfo: [NSLocalizedDescriptionKey: "This file type cannot be previewed on this device."]
        )
        finish()
        return
      }
      self.file = file
      show(file: file.url, title: title, presenter: presenter)
    case .failure(let error):
      openError = error
      finish()
    }
  }

  private func show(file: URL, title: String, presenter: UIViewController) {
    cancelLoading()
    let item = FilePreviewItem()
    item.previewItemURL = file
    item.previewItemTitle = title
    self.item = item
    let preview = FilePreviewController()
    preview.delegate = self
    preview.dataSource = self
    preview.onAppear = { [weak self] in self?.resumePendingDismissal() }
    preview.onDismiss = { [weak self] in self?.finish() }
    controller = preview
    presenter.present(preview, animated: !UIAccessibility.isReduceMotionEnabled) { [self] in
      resumePendingDismissal()
    }
    preview.presentationController?.delegate = self
  }

  /// Shows over the tapped thumbnail that a slow open is on its way.
  private func showSpinner() {
    guard !finished, controller == nil, spinner == nil,
      let source = sources?.view(for: sourceIdentifier),
      let window = source.window
    else { return }
    let backing = UIView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    backing.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    backing.layer.cornerRadius = 22
    backing.isUserInteractionEnabled = false
    let indicator = UIActivityIndicatorView(style: .medium)
    indicator.color = .white
    indicator.center = CGPoint(x: 22, y: 22)
    indicator.startAnimating()
    backing.addSubview(indicator)
    backing.center = source.convert(CGPoint(x: source.bounds.midX, y: source.bounds.midY), to: window)
    window.addSubview(backing)
    spinner = backing
  }

  private func cancelLoading() {
    download?.cancel()
    download = nil
    spinnerDelay?.cancel()
    spinnerDelay = nil
    spinner?.removeFromSuperview()
    spinner = nil
  }

  func dismiss() {
    dismissRequested = true
    guard !finished else { return }
    // A download still running stops now, not when the close transition ends.
    cancelLoading()
    guard let controller else { finish(); return }
    // Drain Close from viewDidAppear after opening or cancelling an interactive dismissal.
    // Starting a second modal transition while UIKit is settling the first can strand it.
    guard !controller.isBeingPresented, !controller.isBeingDismissed else { return }
    controller.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { [self] in finish() }
  }

  private func resumePendingDismissal() {
    // Appearance callbacks run before UIKit has cleared the current transition.
    DispatchQueue.main.async { [weak self] in
      if self?.dismissRequested == true { self?.dismiss() }
    }
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { item == nil ? 0 : 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    item ?? FilePreviewItem()
  }

  private var sourceView: UIView? {
    UIAccessibility.isReduceMotionEnabled ? nil : sources?.view(for: sourceIdentifier)
  }

  func previewController(_ controller: QLPreviewController, transitionViewFor item: QLPreviewItem) -> UIView? {
    sourceView
  }

  func previewController(_ controller: QLPreviewController, frameFor item: QLPreviewItem,
                         inSourceView view: AutoreleasingUnsafeMutablePointer<UIView?>) -> CGRect {
    guard let source = sourceView else { return .zero }
    view.pointee = source
    return source.bounds
  }

  func previewControllerDidDismiss(_ controller: QLPreviewController) { finish() }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish() }

  private func finish() {
    guard !finished else { return }
    finished = true
    cancelLoading()
    file?.remove()
    file = nil
    item = nil
    DispatchQueue.main.async { [completion, openError] in completion(openError) }
    // After queueing the completion, so a new presentation JS starts on seeing this lands behind it.
    onFinish()
  }

  /// Writes the bytes behind a data or http(s) URL to `destination`, returning the MIME type it declares.
  nonisolated private static func copyOriginal(_ url: URL, to destination: URL) async throws -> String? {
    if url.scheme?.lowercased() == "data" {
      let data = try Data(contentsOf: url)
      guard data.count <= maxPreviewDownloadBytes else { throw PreviewFileError.tooLarge }
      try data.write(to: destination, options: .atomic)
      return url.absoluteString.lowercased().hasPrefix("data:image/svg+xml") ? "image/svg+xml" : nil
    }
    guard ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { throw URLError(.unsupportedURL) }
    return try await BoundedDownload.run(url, to: destination, limit: maxPreviewDownloadBytes)
  }

  /// A `file://` URL (the app's media cache or a picker file) is used in place and borrowed; JS keeps it
  /// alive. Anything else is written into a temp directory of its own, which the caller owns.
  nonisolated static func prepareFile(url: URL, title: String) async throws -> PreparedFile {
    try Task.checkCancellation()
    if url.isFileURL {
      guard FileManager.default.isReadableFile(atPath: url.path) else { throw URLError(.fileDoesNotExist) }
      return PreparedFile(url: url, owned: false)
    }
    let directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("taskflow-preview-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    do {
      let download = directory.appendingPathComponent("original")
      let mimeType = try await copyOriginal(url, to: download)
      try Task.checkCancellation()
      // Detect images and PDFs by content; preserve other extensions so Quick Look can decide support.
      let filename = URL(fileURLWithPath: title).lastPathComponent as NSString
      let originalExtension = filename.pathExtension
      var type: UTType?
      if let image = CGImageSourceCreateWithURL(download as CFURL, nil),
        CGImageSourceGetCount(image) > 0, let imageType = CGImageSourceGetType(image),
        let detectedType = UTType(imageType as String) {
        type = detectedType
      } else if CGPDFDocument(download as CFURL) != nil {
        type = .pdf
      } else if originalExtension.lowercased() == "svg" || mimeType == "image/svg+xml" {
        // ImageIO cannot read SVG, and served images such as QR codes often have no extension.
        type = .svg
      }
      let fileExtension: String
      if let type {
        fileExtension = UTType(filenameExtension: originalExtension) == type
          ? originalExtension : type.preferredFilenameExtension ?? originalExtension
      } else {
        fileExtension = originalExtension
      }
      let stem = filename.deletingPathExtension
      var name = String(stem.prefix(60)).components(separatedBy: .controlCharacters).joined(separator: "_")
      while name.utf8.count > 200 { name.removeLast() }
      let baseName = name.isEmpty ? "Preview" : name
      let file = directory.appendingPathComponent(
        fileExtension.isEmpty ? baseName : "\(baseName).\(fileExtension)")
      try FileManager.default.moveItem(at: download, to: file)
      return PreparedFile(url: file, owned: true)
    } catch {
      try? FileManager.default.removeItem(at: directory)
      throw error
    }
  }
}
