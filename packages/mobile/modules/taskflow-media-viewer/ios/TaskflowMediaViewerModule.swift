import ExpoModulesCore
import ImageIO
import UniformTypeIdentifiers

struct ThumbnailBudget: Record {
  @Field var maxPixels: Double = 100_000_000
  @Field var maxFrames: Int = 200
}

/// Chat image thumbnails for the phone. ImageIO reads the header first, so an image over the
/// budget is refused before any pixels are decoded; the thumbnail itself never decodes the full
/// image (`CGImageSourceCreateThumbnailAtIndex` with a max pixel size). Animations give their
/// first frame.
public final class TaskflowMediaViewerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskflowMediaViewer")

    // `output` has no extension: ".png" (alpha) or ".jpg" is appended.
    AsyncFunction("makeThumbnail") {
      (file: URL, output: URL, maxPixel: Int, budget: ThumbnailBudget) -> [String: Any] in
      Self.makeThumbnail(file: file, output: output, maxPixel: maxPixel, budget: budget)
    }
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
    guard
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
      let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
      width > 0, height > 0
    else { return failure("unreadable") }
    if width * height > budget.maxPixels { return failure("too-large") }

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
    let properties: [CFString: Any] =
      hasAlpha ? [:] : [kCGImageDestinationLossyCompressionQuality: 0.9]
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
      try? FileManager.default.removeItem(at: target)
      return failure("unreadable")
    }
    return ["uri": target.absoluteString, "width": image.width, "height": image.height]
  }
}
