import ExpoModulesCore
import UIKit

struct TaskflowTab: Record, Equatable {
  @Field var id: String = ""
  @Field var label: String = ""

  static func == (lhs: TaskflowTab, rhs: TaskflowTab) -> Bool {
    lhs.id == rhs.id && lhs.label == rhs.label
  }
}

/// The main tabs as one native `UITabBar` view.
public final class TaskflowTabBarModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskflowTabBar")

    View(TaskflowTabBarView.self) {
      Events("onSelectTab")
      Prop("tabs") { (view: TaskflowTabBarView, value: [TaskflowTab]) in view.tabs = value }
      Prop("badges") { (view: TaskflowTabBarView, value: [String: Int]) in view.badges = value }
      Prop("badgeColor") { (view: TaskflowTabBarView, value: UIColor) in view.badgeColor = value }
      Prop("badgeTextColor") { (view: TaskflowTabBarView, value: UIColor) in
        view.badgeTextColor = value
      }
      Prop("selectedTab") { (view: TaskflowTabBarView, value: String) in view.selectedTab = value }
      Prop("tint") { (view: TaskflowTabBarView, value: UIColor) in view.tint = value }
      Prop("dark") { (view: TaskflowTabBarView, value: Bool) in view.dark = value }
    }
  }
}
