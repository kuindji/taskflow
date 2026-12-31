import Foundation

/// Compiled together with `PushEnvelope.swift` by `check-push-envelope.ts`.
@main
struct Check {
  static let now = Date(timeIntervalSince1970: 1_800_000_000)
  static let nowMs = 1_800_000_000_000

  static func main() throws {
    let file = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
    let fixture = try JSONSerialization.jsonObject(with: file) as! [String: Any]
    let key = fixture["key"] as! [String: String]
    let contents = fixture["contents"] as! [String: Any]
    let envelope = fixture["envelope"] as! [String: Any]
    let id = key["id"]!
    let secret = key["secret"]!

    // As the phone saves it, with fields that the extension doesn't know.
    let entry: [String: Any] = ["keyId": id, "secret": secret, "device": "x", "pending": true]
    let other: [String: Any] = ["keyId": "AAAAAAAAAAA", "secret": String(repeating: "A", count: 43)]
    let keyring = try ring([other, entry])

    guard case .opened(let opened) = keyring.open(envelope, now: now) else {
      fail("the fixture didn't open")
    }
    expect(opened.text == contents["text"] as? String, "text")
    expect(opened.answerable == contents["answerable"] as? Bool, "answerable")
    expect(opened.thread == contents["thread"] as? String, "thread")
    expect(opened.data == contents["data"] as? [String: String], "data")

    expect(try ring([other]).open(envelope, now: now).isUnknownKey, "another ID")
    expect(try ring([]).open(envelope, now: now).isUnknownKey, "an empty keyring")
    let expired = entry.merging(["expiresAt": nowMs]) { $1 }
    expect(try ring([expired]).open(envelope, now: now).isUnknownKey, "an expired entry")
    let ending = entry.merging(["expiresAt": nowMs + 1]) { $1 }
    expect(try ring([ending]).open(envelope, now: now).isOpened, "an entry that ends later")

    let wrong = entry.merging(["secret": String(repeating: "A", count: 43)]) { $1 }
    expect(try ring([wrong]).open(envelope, now: now).isUnreadable, "a wrong secret")
    let short = entry.merging(["secret": "AAAA"]) { $1 }
    expect(try ring([short]).open(envelope, now: now).isUnreadable, "a short secret")

    let sealed = envelope["c"] as! String
    let changed = (sealed.first == "A" ? "B" : "A") + sealed.dropFirst()
    for (name, value) in [("c", changed), ("c", "AAAA"), ("c", "*"), ("n", "AAAA"), ("v", 2)]
      as [(String, Any)]
    {
      let broken = envelope.merging([name: value]) { $1 }
      expect(keyring.open(broken, now: now).isUnreadable, "\(name) = \(value)")
    }
    for name in ["v", "k", "n", "c"] {
      let broken = envelope.filter { $0.key != name }
      expect(keyring.open(broken, now: now).isUnreadable, "no \(name)")
    }

    expect(PushKeyring(json: Data("{".utf8)) == nil, "a keyring that isn't JSON")
    print("ok")
  }

  static func ring(_ entries: [[String: Any]]) throws -> PushKeyring {
    guard let ring = PushKeyring(json: try JSONSerialization.data(withJSONObject: entries)) else {
      fail("a keyring didn't load")
    }
    return ring
  }

  static func expect(_ condition: Bool, _ what: String) {
    if !condition { fail(what) }
  }

  static func fail(_ what: String) -> Never {
    FileHandle.standardError.write(Data("failed: \(what)\n".utf8))
    exit(1)
  }
}

extension PushOpening {
  fileprivate var isOpened: Bool { if case .opened = self { true } else { false } }
  fileprivate var isUnknownKey: Bool { if case .unknownKey = self { true } else { false } }
  fileprivate var isUnreadable: Bool { if case .unreadable = self { true } else { false } }
}
