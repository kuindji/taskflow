import ExpoModulesCore
import UIKit

/// Drags that start inside this view never swipe the page back. They still reach the children and
/// scroll the list around the view.
final class TaskflowBackSwipeGuardView: ExpoView, UIGestureRecognizerDelegate {
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Does nothing itself: the back gesture has to wait for it to fail, and a drag makes it succeed.
    let pan = UIPanGestureRecognizer()
    pan.cancelsTouchesInView = false
    pan.delaysTouchesEnded = false
    pan.delegate = self
    addGestureRecognizer(pan)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldBeRequiredToFailBy other: UIGestureRecognizer
  ) -> Bool {
    isBackGesture(other)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    !isBackGesture(other)
  }

  private func isBackGesture(_ gesture: UIGestureRecognizer) -> Bool {
    var responder: UIResponder? = self
    while let current = responder {
      if let navigation = current as? UINavigationController {
        if gesture === navigation.interactivePopGestureRecognizer { return true }
        if #available(iOS 26.0, *), gesture === navigation.interactiveContentPopGestureRecognizer {
          return true
        }
      }
      responder = current.next
    }
    return false
  }
}
