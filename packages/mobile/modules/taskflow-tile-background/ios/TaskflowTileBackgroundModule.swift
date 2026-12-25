import ExpoModulesCore
import UIKit

public final class TaskflowTileBackgroundModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskflowTileBackground")

    View(TaskflowTileBackgroundView.self) {
      Prop("canvasColor") { (view: TaskflowTileBackgroundView, color: UIColor) in
        view.canvasColor = color
      }
      Prop("tileColor") { (view: TaskflowTileBackgroundView, color: UIColor) in
        view.tileColor = color
      }
      Prop("tileOpacity") { (view: TaskflowTileBackgroundView, opacity: Double) in
        view.tileOpacity = opacity
      }

      OnViewDidUpdateProps { (view: TaskflowTileBackgroundView) in
        view.updateBackground()
      }
    }
  }
}
