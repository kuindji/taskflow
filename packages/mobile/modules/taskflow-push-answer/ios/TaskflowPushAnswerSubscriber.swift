import ExpoModulesCore
import ExpoNotifications
import UIKit
import UserNotifications

/// The Mac puts this category on a request that can be answered by button.
let requestCategory = "taskflow.request"

/// Puts Approve and Deny on an agent's request and answers it in Swift. A button wakes the app in
/// the background, where React Native may never start, and expo-notifications tells iOS that the
/// press is handled before JavaScript could have sent anything.
public final class TaskflowPushAnswerSubscriber: ExpoAppDelegateSubscriber, NotificationDelegate {
  private var application: UIApplication?
  private static let decisions = ["taskflow.approve": "allow_once", "taskflow.deny": "deny"]

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    self.application = application
    // Without `.authenticationRequired` they work on a locked phone and on the watch, as the owner
    // wants. Without `.foreground` the app stays closed.
    let approve = UNNotificationAction(identifier: "taskflow.approve", title: "Approve")
    let deny = UNNotificationAction(identifier: "taskflow.deny", title: "Deny", options: .destructive)
    UNUserNotificationCenter.current().setNotificationCategories([
      UNNotificationCategory(
        identifier: requestCategory, actions: [approve, deny], intentIdentifiers: [])
    ])
    NotificationCenterManager.shared.addDelegate(self)
    return true
  }

  /// `NotificationCenterManager` calls the completion handler itself, for all its delegates.
  public func didReceive(
    _ response: UNNotificationResponse, completionHandler: @escaping () -> Void
  ) -> Bool {
    // A tap stays with JavaScript.
    guard let decision = Self.decisions[response.actionIdentifier] else { return false }
    let content = response.notification.request.content
    guard let application, let answer = PushAnswer(content: content, decision: decision)
    else { return true }
    PushAnswerDelivery(answer, application: application).start()
    return true
  }
}
