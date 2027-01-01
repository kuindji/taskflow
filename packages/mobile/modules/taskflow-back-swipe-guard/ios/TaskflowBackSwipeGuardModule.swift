import ExpoModulesCore

public final class TaskflowBackSwipeGuardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskflowBackSwipeGuard")

    View(TaskflowBackSwipeGuardView.self) {}
  }
}
