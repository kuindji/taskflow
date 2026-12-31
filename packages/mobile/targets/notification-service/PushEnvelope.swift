import CryptoKit
import Foundation
import Security

/// What only the paired computer and this phone can read.
struct PushContents: Decodable {
  let text: String
  /// Shows Approve and Deny.
  let answerable: Bool
  let thread: String
  /// What the app puts under `taskflow` for the tap, the buttons and the clearing.
  let data: [String: String]
}

enum PushOpening {
  case opened(PushContents)
  /// Sent for a pairing that is over, or with a key that was replaced.
  case unknownKey
  case unreadable
}

/// The message keys, one or more per paired computer.
struct PushKeyring {
  private struct Entry: Decodable {
    let keyId: String
    let secret: String
    /// In milliseconds, once the key was replaced.
    let expiresAt: Double?
  }

  /// The computer's `push-envelope.ts` uses the same.
  private static let additionalData = Data("taskflow-push-v1".utf8)
  private static let nonceBytes = 12

  private let entries: [Entry]

  /// The saved item: `[{ "keyId", "secret", "expiresAt"? }]`. Other fields are ignored.
  init?(json: Data) {
    guard let entries = try? JSONDecoder().decode([Entry].self, from: json) else { return nil }
    self.entries = entries
  }

  /// JavaScript saves them as one Keychain item through expo-secure-store, in the group that the app
  /// shares with this extension. Nil when it can't be read, such as before the first unlock.
  static func load() -> PushKeyring? {
    let key = Data("taskflow.push-keys.v1".utf8)
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "app:no-auth",
      kSecAttrGeneric: key,
      kSecAttrAccount: key,
      kSecMatchLimit: kSecMatchLimitOne,
      kSecReturnData: true,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { return PushKeyring(json: Data("[]".utf8)) }
    guard status == errSecSuccess, let data = item as? Data else { return nil }
    return PushKeyring(json: data)
  }

  /// `sealed` is the envelope as it came: `{ "v", "k", "n", "c" }`.
  func open(_ sealed: [AnyHashable: Any], now: Date) -> PushOpening {
    guard sealed["v"] as? Int == 1, let keyId = sealed["k"] as? String,
      let nonce = Self.bytes(sealed["n"]), nonce.count == Self.nonceBytes,
      let ciphertext = Self.bytes(sealed["c"])
    else { return .unreadable }
    let nowMs = now.timeIntervalSince1970 * 1000
    let current = entries.first { $0.keyId == keyId && $0.expiresAt ?? .infinity > nowMs }
    guard let current else { return .unknownKey }
    guard let secret = Self.bytes(current.secret),
      let box = try? AES.GCM.SealedBox(combined: nonce + ciphertext),
      let json = try? AES.GCM.open(
        box, using: SymmetricKey(data: secret), authenticating: Self.additionalData),
      let contents = try? JSONDecoder().decode(PushContents.self, from: json)
    else { return .unreadable }
    return .opened(contents)
  }

  /// Base64url without padding.
  private static func bytes(_ value: Any?) -> Data? {
    guard let text = value as? String else { return nil }
    let base64 = text.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    return Data(base64Encoded: base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4))
  }
}
