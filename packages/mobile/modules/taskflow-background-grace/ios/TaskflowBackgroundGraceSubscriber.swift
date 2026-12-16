// Ported from pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde,
// apps/mobile/modules/t3-native-controls/ios/T3BackgroundGraceSubscriber.swift.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

import ExpoModulesCore
import UIKit

public final class TaskflowBackgroundGraceSubscriber: ExpoAppDelegateSubscriber {
  private var task = UIBackgroundTaskIdentifier.invalid

  public func applicationWillResignActive(_ application: UIApplication) {
    guard task == .invalid else { return }
    task = application.beginBackgroundTask(withName: "Taskflow connection grace") { [weak self] in
      self?.endTask(application)
    }
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    endTask(application)
  }

  private func endTask(_ application: UIApplication) {
    guard task != .invalid else { return }
    application.endBackgroundTask(task)
    task = .invalid
  }
}
