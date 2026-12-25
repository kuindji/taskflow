import ExpoModulesCore
import UIKit

/// A colour with the chat tile on it, tinted, behind its children.
final class TaskflowTileBackgroundView: ExpoView {
  var canvasColor: UIColor = .clear
  var tileColor: UIColor = .black
  var tileOpacity = 0.0

  private struct Paint: Equatable {
    let canvas: UIColor
    let ink: UIColor
    let opacity: Double
  }

  private static let tile: UIImage? = {
    let images = Bundle(for: TaskflowTileBackgroundView.self)
      .url(forResource: "TaskflowTileBackgroundImages", withExtension: "bundle")
      .flatMap(Bundle.init(url:))
    return UIImage(named: "taskflow-chat-tile", in: images, compatibleWith: nil)
  }()
  /// The last tile painted, shared by every chat. Only one: it takes about 5 MB at 3x, and trying
  /// themes would keep one for each.
  private static var painted: (paint: Paint, image: UIImage)?

  private let tileLayer = CALayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // React Native puts its own background layers at -1024, and children have to stay above the tile.
    tileLayer.zPosition = -1025
    layer.insertSublayer(tileLayer, at: 0)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    withoutAnimation { tileLayer.frame = bounds }
  }

  func updateBackground() {
    guard tileOpacity > 0, let tile = Self.tile else {
      withoutAnimation { tileLayer.backgroundColor = canvasColor.cgColor }
      return
    }
    let paint = Paint(canvas: canvasColor, ink: tileColor, opacity: tileOpacity)
    let image: UIImage
    if let painted = Self.painted, painted.paint == paint {
      image = painted.image
    } else {
      image = Self.draw(tile, paint)
      Self.painted = (paint, image)
    }
    // Expo applies props after React Native has painted the view's background, so the tile has a
    // layer of its own.
    withoutAnimation {
      tileLayer.contentsScale = tile.scale
      tileLayer.backgroundColor = UIColor(patternImage: image).cgColor
    }
  }

  private static func draw(_ tile: UIImage, _ paint: Paint) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = tile.scale
    format.opaque = true
    let rect = CGRect(origin: .zero, size: tile.size)
    return UIGraphicsImageRenderer(size: tile.size, format: format).image { context in
      paint.canvas.setFill()
      context.fill(rect)
      // Core Animation draws a pattern upside down, so the tile is stored flipped.
      context.cgContext.translateBy(x: 0, y: rect.height)
      context.cgContext.scaleBy(x: 1, y: -1)
      tile.withTintColor(paint.ink, renderingMode: .alwaysOriginal)
        .draw(in: rect, blendMode: .normal, alpha: CGFloat(paint.opacity))
    }
  }

  private func withoutAnimation(_ change: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    change()
    CATransaction.commit()
  }
}
