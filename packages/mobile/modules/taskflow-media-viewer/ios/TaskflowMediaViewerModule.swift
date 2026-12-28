// The viewer half (presentFiles … View(PresentationSource), presentVideo, saveToMediaLibrary,
// shareFileFromSource and the presenter helpers below) is ported from t3code (MIT):
// apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift at 9fee7d719e (lines 9-17,
// 72-162, 293-404). Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

import ExpoModulesCore
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers

struct ThumbnailBudget: Record {
  @Field var maxPixels: Double = 100_000_000
  @Field var maxFrames: Int = 200
}

/// Width × height of an image's first frame from its header, without decoding pixels.
func imagePixelArea(_ source: CGImageSource) -> Double? {
  guard
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
    let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
    let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
    width > 0, height > 0
  else { return nil }
  return width * height
}

/// Chat image thumbnails for the phone, and the full-screen viewer, Quick Look, video, Save to
/// Photos and Share. ImageIO reads the header first, so an image over the budget is refused before
/// any pixels are decoded; the thumbnail itself never decodes the full image
/// (`CGImageSourceCreateThumbnailAtIndex` with a max pixel size). Animations give their first frame.
public final class TaskflowMediaViewerModule: Module {
  private let presentationSources = TaskflowPresentationSources()
  private var videoPresentation: TaskflowVideoPresentation?
  private var filePresentation: TaskflowFilePresentation?
  private var imageViewer: TaskflowImageViewer?
  /// The last file preview that closed. Written on main, read synchronously from JS.
  private let filePreviewActivity = NSLock()
  private var finishedFilePreview: String?

  public func definition() -> ModuleDefinition {
    Name("TaskflowMediaViewer")
    Events("onImagePageChange")
    Constant("supportsImagePageChanges") { true }

    // `output` has no extension: ".png" (alpha) or ".jpg" is appended.
    AsyncFunction("makeThumbnail") {
      (file: URL, output: URL, maxPixel: Int, budget: ThumbnailBudget) -> [String: Any] in
      Self.makeThumbnail(file: file, output: output, maxPixel: maxPixel, budget: budget)
    }

    AsyncFunction("presentVideo") { (url: URL, title: String, sourceIdentifier: String, identifier: String, promise: Promise) in
      try self.presentVideo(
        url: url,
        title: title,
        sourceIdentifier: sourceIdentifier,
        identifier: identifier,
        promise: promise
      )
    }.runOnQueue(.main)

    AsyncFunction("presentFile") { (url: URL, title: String, sourceIdentifier: String, identifier: String, promise: Promise) in
      try self.presentFile(url: url, title: title, sourceIdentifier: sourceIdentifier,
                           identifier: identifier, promise: promise)
    }.runOnQueue(.main)

    // A nil URL is still resolving in JS and arrives later through updateFile.
    // The promise settles once the viewer has closed and let go of every file.
    AsyncFunction("presentFiles") { (urls: [URL?], titles: [String], selectedIndex: Int, sourceIdentifiers: [String], identifier: String, promise: Promise) in
      try self.presentFiles(urls: urls, titles: titles, selectedIndex: selectedIndex,
                            sourceIdentifiers: sourceIdentifiers, identifier: identifier, promise: promise)
    }.runOnQueue(.main)

    // A tap can reach JS before the old viewer's close does; this tells it whether that viewer is gone.
    // A presentation main has not started yet reads as still open.
    Function("isFilePreviewFinished") { (identifier: String) -> Bool in
      self.filePreviewActivity.withLock { self.finishedFilePreview == identifier }
    }

    // A nil URL marks the item as one that could not be resolved. `shareUrl` is a borrowed local
    // file Share sends instead of the shown one (an SVG's original behind its raster).
    AsyncFunction("updateFile") { (identifier: String, index: Int, url: URL?, shareUrl: URL?) in
      if self.imageViewer?.identifier == identifier {
        self.imageViewer?.update(index: index, url: url, shareUrl: shareUrl)
      }
    }.runOnQueue(.main)

    // Closes the viewer or Quick Look with this identifier; its downloads stop at once.
    AsyncFunction("dismissFile") { (identifier: String) in
      self.dismissFilePresentation(identifier: identifier)
    }.runOnQueue(.main)

    OnDestroy {
      let presentation = self.videoPresentation
      let file = self.filePresentation
      let images = self.imageViewer
      DispatchQueue.main.async {
        presentation?.dismiss()
        file?.dismiss()
        images?.dismiss()
      }
    }

    View(TaskflowPresentationSourceView.self) {
      ViewName("PresentationSource")
      Prop("identifier") { (view: TaskflowPresentationSourceView, identifier: String) in
        view.sources = self.presentationSources
        view.identifier = identifier
      }
    }

    AsyncFunction("shareFileFromSource") { (url: URL, title: String, identifier: String, promise: Promise) in
      try self.shareFile(url: url, title: title, sourceIdentifier: identifier, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("saveToMediaLibrary") { (url: URL, mimeType: String, name: String, promise: Promise) in
      Self.saveToMediaLibrary(url: url, mimeType: mimeType, name: name, promise: promise)
    }
  }

  private func presentFiles(urls: [URL?], titles: [String], selectedIndex: Int, sourceIdentifiers: [String],
                            identifier: String, promise: Promise) throws {
    guard !urls.isEmpty, urls.count == titles.count, urls.count == sourceIdentifiers.count,
      urls.indices.contains(selectedIndex)
    else {
      throw URLError(.badURL)
    }
    // A viewer still animating closed must not block the next one, as Quick Look's error alert did.
    imageViewer?.finishImmediately()
    guard filePresentation == nil, videoPresentation == nil,
      let presenter = appContext?.utilities?.currentViewController()
    else { throw URLError(.cannotLoadFromNetwork) }
    let viewer = TaskflowImageViewer(
      identifier: identifier, sources: presentationSources, sourceIdentifiers: sourceIdentifiers,
      onFinish: { [weak self] in self?.setFinishedFilePreview(identifier) },
      completion: { [weak self] error in
        if self?.imageViewer?.identifier == identifier { self?.imageViewer = nil }
        if let error { promise.reject(error) } else { promise.resolve(nil) }
      }
    )
    viewer.onPageChange = { [weak self] index in
      self?.sendEvent("onImagePageChange", ["id": identifier, "index": index])
    }
    imageViewer = viewer
    viewer.present(urls: urls, titles: titles, selectedIndex: selectedIndex, from: presenter)
  }

  private func presentVideo(url: URL, title: String, sourceIdentifier: String, identifier: String, promise: Promise) throws {
    let isPlayableURL = url.isFileURL
      ? FileManager.default.isReadableFile(atPath: url.path)
      : (["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil)
    guard videoPresentation == nil, filePresentation == nil, imageViewer == nil,
      let presenter = appContext?.utilities?.currentViewController(),
      isPlayableURL
    else {
      throw NSError(
        domain: "TaskflowVideo",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "The video preview is no longer available."]
      )
    }
    let presentation = TaskflowVideoPresentation(
      identifier: identifier, url: url, title: title,
      completion: { [weak self] error in
        self?.videoPresentation = nil
        if let error { promise.reject(error) } else { promise.resolve(nil) }
      }
    )
    videoPresentation = presentation
    presentation.present(from: presenter, sources: presentationSources, sourceIdentifier: sourceIdentifier)
  }

  private func makeFilePresentation(sourceIdentifier: String, identifier: String,
                                    promise: Promise) throws -> TaskflowFilePresentation {
    guard filePresentation == nil, videoPresentation == nil, imageViewer == nil,
      appContext?.utilities?.currentViewController() != nil
    else { throw URLError(.cannotLoadFromNetwork) }
    let file = TaskflowFilePresentation(
      identifier: identifier, sources: presentationSources, sourceIdentifier: sourceIdentifier,
      onFinish: { [weak self] in self?.setFinishedFilePreview(identifier) },
      completion: { [weak self] error in
        self?.filePresentation = nil
        if let error { promise.reject(error) } else { promise.resolve(nil) }
      }
    )
    filePresentation = file
    return file
  }

  private func setFinishedFilePreview(_ identifier: String) {
    filePreviewActivity.withLock { finishedFilePreview = identifier }
  }

  private func presentFile(url: URL, title: String, sourceIdentifier: String,
                           identifier: String, promise: Promise) throws {
    let file = try makeFilePresentation(sourceIdentifier: sourceIdentifier, identifier: identifier, promise: promise)
    guard let presenter = appContext?.utilities?.currentViewController() else { file.dismiss(); return }
    file.present(url: url, title: title, from: presenter)
  }

  private func dismissFilePresentation(identifier: String) {
    if filePresentation?.identifier == identifier { filePresentation?.dismiss() }
    if imageViewer?.identifier == identifier { imageViewer?.dismiss() }
  }

  // Photos names the asset itself; `name` only becomes the resource's original file name.
  private static func saveToMediaLibrary(url: URL, mimeType: String, name: String, promise: Promise) {
    let isVideo = mimeType.hasPrefix("video/")
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else {
        promise.reject(NSError(
          domain: "TaskflowPhotos",
          code: 1,
          userInfo: [NSLocalizedDescriptionKey: "Allow Taskflow to add photos in Settings."]
        ))
        return
      }
      PHPhotoLibrary.shared().performChanges({
        let options = PHAssetResourceCreationOptions()
        options.uniformTypeIdentifier = UTType(mimeType: mimeType)?.identifier
        options.originalFilename = name
        PHAssetCreationRequest.forAsset().addResource(
          with: isVideo ? .video : .photo, fileURL: url, options: options)
      }, completionHandler: { saved, error in
        if saved {
          promise.resolve(nil)
        } else {
          promise.reject(error ?? NSError(
            domain: "TaskflowPhotos",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: isVideo ? "Photos could not save this video." : "Photos could not save this image."]
          ))
        }
      })
    }
  }

  private func shareFile(url: URL, title: String, sourceIdentifier: String, promise: Promise) throws {
    guard let presenter = appContext?.utilities?.currentViewController() else {
      throw NSError(
        domain: "TaskflowPresentation",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "The presenting screen is no longer open."]
      )
    }
    try presentFileShare(
      url: url,
      title: title,
      source: presentationSources.view(for: sourceIdentifier),
      presenter: presenter,
      promise: promise
    )
  }

  private static func failure(_ reason: String) -> [String: Any] {
    ["error": reason]
  }

  static func makeThumbnail(file: URL, output: URL, maxPixel: Int, budget: ThumbnailBudget)
    -> [String: Any]
  {
    let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithURL(file as CFURL, sourceOptions),
      CGImageSourceGetType(source) != nil
    else { return failure("unreadable") }
    let count = CGImageSourceGetCount(source)
    guard count > 0 else { return failure("unreadable") }
    if count > budget.maxFrames { return failure("too-large") }
    guard let area = imagePixelArea(source) else { return failure("unreadable") }
    if area > budget.maxPixels { return failure("too-large") }

    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixel),
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { return failure("unreadable") }

    let opaque: [CGImageAlphaInfo] = [.none, .noneSkipFirst, .noneSkipLast]
    let hasAlpha = !opaque.contains(image.alphaInfo)
    let type = hasAlpha ? UTType.png : UTType.jpeg
    let target = output.appendingPathExtension(hasAlpha ? "png" : "jpg")
    try? FileManager.default.removeItem(at: target)
    guard
      let destination = CGImageDestinationCreateWithURL(
        target as CFURL, type.identifier as CFString, 1, nil)
    else { return failure("unreadable") }
    let encoding: [CFString: Any] =
      hasAlpha ? [:] : [kCGImageDestinationLossyCompressionQuality: 0.9]
    CGImageDestinationAddImage(destination, image, encoding as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
      try? FileManager.default.removeItem(at: target)
      return failure("unreadable")
    }
    return ["uri": target.absoluteString, "width": image.width, "height": image.height]
  }
}
