import Foundation
import UserNotifications

/// iOS runs it before it shows a notification that came through the relay, also on a locked phone.
/// It has one instance per notification.
final class NotificationService: UNNotificationServiceExtension {
  /// Until the notification is shown.
  private struct Pending {
    let original: UNNotificationContent
    let show: (UNNotificationContent) -> Void
  }

  /// iOS may run out of patience while the notification is being opened, on another thread.
  private let lock = NSLock()
  private var pending: Pending?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    let original = request.content
    lock.withLock { pending = Pending(original: original, show: contentHandler) }
    finish(with: Self.readable(original))
  }

  override func serviceExtensionTimeWillExpire() {
    finish(with: nil)
  }

  /// Without contents it shows what came. Only the first call shows anything.
  private func finish(with content: UNNotificationContent?) {
    let taken = lock.withLock {
      defer { pending = nil }
      return pending
    }
    guard let taken else { return }
    taken.show(content ?? taken.original)
  }

  /// Nil when it should show as it came: the general text, with sound.
  private static func readable(_ original: UNNotificationContent) -> UNNotificationContent? {
    guard let sealed = original.userInfo["sealed"] as? [AnyHashable: Any],
      let keyring = PushKeyring.load(),
      let content = original.mutableCopy() as? UNMutableNotificationContent
    else { return nil }
    switch keyring.open(sealed, now: Date()) {
    case .opened(let contents):
      content.body = contents.text
      content.threadIdentifier = contents.thread
      content.userInfo["sealed"] = nil
      content.userInfo["taskflow"] = contents.data
      // The app gives it Approve and Deny: `modules/taskflow-push-answer`.
      if contents.answerable { content.categoryIdentifier = "taskflow.request" }
    case .unknownKey:
      content.sound = nil
      content.interruptionLevel = .passive
    case .unreadable:
      return nil
    }
    return content
  }
}
