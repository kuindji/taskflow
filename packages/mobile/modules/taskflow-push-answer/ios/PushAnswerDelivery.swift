import Synchronization
import UIKit
import UserNotifications

/// A pressed button, with what its notification said.
struct PushAnswer {
  /// Holds the request on our own notification: `taskflow` there is only for the tap.
  static let retryKey = "taskflowAnswer"

  let device: String
  let sessionId: String
  let requestId: String
  let decision: String
  /// What the first notification said, such as "Claude needs approval in Some task".
  let subject: String

  init?(content: UNNotificationContent, decision: String) {
    let data = content.userInfo[Self.retryKey] ?? content.userInfo["taskflow"]
    guard let data = data as? [String: Any], let device = data["device"] as? String,
      let sessionId = data["sessionId"] as? String, let requestId = data["requestId"] as? String
    else { return nil }
    self.device = device
    self.sessionId = sessionId
    self.requestId = requestId
    self.decision = decision
    self.subject = content.title.isEmpty ? content.body : content.title
  }
}

/// Keeps the app awake while an answer goes out, and says so when it didn't get through. The note is
/// scheduled with iOS before anything is sent, so it also comes when iOS ends the app first. Nothing
/// here waits for the main thread, which a cold start or iOS's snapshot of the app can block.
final class PushAnswerDelivery: Sendable {
  private struct State {
    var backgroundTask = UIBackgroundTaskIdentifier.invalid
    var sending: Task<PushAnswerFailure?, Never>?
    /// iOS took the time back. The scheduled note speaks for this answer from here on.
    var expired = false
  }

  /// iOS gives about 30 seconds.
  private static let limit = Duration.seconds(20)
  /// When the scheduled note comes, unless the answer's outcome replaced it.
  private static let noteDelay: TimeInterval = 25

  private let answer: PushAnswer
  private let application: UIApplication
  /// New for each attempt: one that wakes up late can't touch the notes of a retry.
  private let attempt = UUID().uuidString
  private let state = Mutex(State())

  init(_ answer: PushAnswer, application: UIApplication) {
    self.answer = answer
    self.application = application
  }

  func start() {
    let trigger = UNTimeIntervalNotificationTrigger(timeInterval: Self.noteDelay, repeats: false)
    let fallback = note(.unreachable(label: "your computer"), id: fallbackId, trigger: trigger)
    let (scheduled, scheduling) = AsyncStream.makeStream(of: Never.self)
    UNUserNotificationCenter.current().add(fallback) { _ in scheduling.finish() }
    let backgroundTask = application.beginBackgroundTask(withName: "Taskflow answer") {
      self.expire()
    }
    let answer = answer
    let sending = Task.detached { await PushAnswerSender().send(answer) }
    let expired = state.withLock { state in
      state.backgroundTask = backgroundTask
      state.sending = sending
      return state.expired
    }
    if expired { expire() }
    let timer = Task.detached {
      try await Task.sleep(for: Self.limit)
      sending.cancel()
    }
    Task.detached {
      let failure = await sending.value
      timer.cancel()
      // iOS can only cancel a note it already has.
      for await _ in scheduled {}
      await self.finish(failure)
    }
  }

  /// Replaces the scheduled note with what happened, and lets the app sleep once iOS knows.
  private func finish(_ failure: PushAnswerFailure?) async {
    let center = UNUserNotificationCenter.current()
    if let failure {
      if state.withLock({ $0.expired }) { return }
      do {
        // Before the scheduled one goes, so that there is a note whenever iOS ends the app.
        try await center.add(note(failure, id: "taskflow-answer-\(attempt)", trigger: nil))
      } catch {
        return end()
      }
    }
    center.removePendingNotificationRequests(withIdentifiers: [fallbackId])
    center.removeDeliveredNotifications(withIdentifiers: [fallbackId])
    // Removing reports nothing back. This answer comes after it.
    _ = await center.pendingNotificationRequests()
    end()
  }

  /// iOS ends the app when its handler returns with the task still open.
  private func expire() {
    let sending = state.withLock { state in
      state.expired = true
      return state.sending
    }
    sending?.cancel()
    end()
  }

  private var fallbackId: String { "taskflow-answer-\(attempt)-fallback" }

  private func note(
    _ failure: PushAnswerFailure, id: String, trigger: UNNotificationTrigger?
  ) -> UNNotificationRequest {
    let content = UNMutableNotificationContent()
    content.title = answer.subject
    content.body = failure.text
    content.sound = .default
    content.threadIdentifier = answer.sessionId
    // Without the request's ID, or the open app takes it for the alert it already showed.
    content.userInfo = ["taskflow": ["device": answer.device, "sessionId": answer.sessionId]]
    if failure.canRetry {
      content.categoryIdentifier = requestCategory
      content.userInfo[PushAnswer.retryKey] = [
        "device": answer.device, "sessionId": answer.sessionId, "requestId": answer.requestId,
      ]
    }
    return UNNotificationRequest(identifier: id, content: content, trigger: trigger)
  }

  private func end() {
    let task = state.withLock { state in
      defer { state.backgroundTask = .invalid }
      return state.backgroundTask
    }
    if task != .invalid { application.endBackgroundTask(task) }
  }
}
