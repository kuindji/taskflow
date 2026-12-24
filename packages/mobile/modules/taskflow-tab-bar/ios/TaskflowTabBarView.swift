// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, fadb1847): apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift

import ExpoModulesCore
import UIKit

private final class MainTabBar: UITabBar {
  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    invalidateIntrinsicContentSize()
  }
}

final class TaskflowTabBarView: ExpoView, UITabBarDelegate {
  let onSelectTab = EventDispatcher()
  private let tabBar = MainTabBar()

  var tabs: [TaskflowTab] = [] { didSet { if tabs != oldValue { updateItems() } } }
  /// Counts by tab id. Apart from `tabs`, whose change rebuilds the items and with them the
  /// selection highlight.
  var badges: [String: Int] = [:] { didSet { if badges != oldValue { updateBadges() } } }
  var badgeColor: UIColor = .systemRed { didSet { updateBadgeColors() } }
  var badgeTextColor: UIColor = .white { didSet { updateBadgeColors() } }
  var selectedTab = "" { didSet { updateSelection() } }
  var tint: UIColor = .systemBlue { didSet { tabBar.tintColor = tint } }
  var dark = false { didSet { overrideUserInterfaceStyle = dark ? .dark : .light } }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    tabBar.itemPositioning = .fill
    // iPad's regular bar uses a compressed inline row even with fill positioning.
    // In the sidebar column the bar needs the same full-size items as on a phone.
    tabBar.traitOverrides.horizontalSizeClass = .compact
    tabBar.delegate = self
    tabBar.translatesAutoresizingMaskIntoConstraints = false
    addSubview(tabBar)
    NSLayoutConstraint.activate([
      tabBar.leadingAnchor.constraint(equalTo: leadingAnchor),
      tabBar.trailingAnchor.constraint(equalTo: trailingAnchor),
      tabBar.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  private func updateItems() {
    let icons = Bundle(for: Self.self)
      .url(forResource: "TaskflowTabBarIcons", withExtension: "bundle")
      .flatMap(Bundle.init(url:))
    tabBar.items = tabs.enumerated().map { index, tab in
      let icon = UIImage(named: "taskflow-tab-\(tab.id)", in: icons, compatibleWith: nil)
      let item = UITabBarItem(
        title: tab.label, image: icon?.withRenderingMode(.alwaysTemplate), tag: index)
      item.accessibilityIdentifier = "main-tab-\(tab.id)"
      return item
    }
    updateSelection()
    updateBadges()
  }

  private func updateBadges() {
    for (tab, item) in zip(tabs, tabBar.items ?? []) {
      let count = badges[tab.id] ?? 0
      item.badgeValue = count > 99 ? "99+" : count > 0 ? String(count) : nil
    }
  }

  /// Through the bar's appearance: iOS 27's glass bar ignores the items' own badge colours.
  private func updateBadgeColors() {
    let appearance = UITabBarAppearance(barAppearance: tabBar.standardAppearance)
    for layout in [
      appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance,
      appearance.compactInlineLayoutAppearance,
    ] {
      for state in [layout.normal, layout.selected] {
        state.badgeBackgroundColor = badgeColor
        state.badgeTextAttributes = [.foregroundColor: badgeTextColor]
      }
    }
    tabBar.standardAppearance = appearance
    tabBar.scrollEdgeAppearance = appearance
  }

  private func updateSelection() {
    guard let index = tabs.firstIndex(where: { $0.id == selectedTab }),
      let item = tabBar.items?[index], tabBar.selectedItem !== item
    else { return }
    tabBar.selectedItem = item
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateSelection()
  }

  // The host is taller than the bar; everything outside the bar belongs to the content below.
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    tabBar.hitTest(convert(point, to: tabBar), with: event)
  }

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard tabs.indices.contains(item.tag) else { return }
    onSelectTab(["tab": tabs[item.tag].id])
  }
}
