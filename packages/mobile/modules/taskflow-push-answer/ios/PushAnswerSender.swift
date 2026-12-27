import Foundation
import Security

/// Why an answer didn't go through, as the owner reads it.
enum PushAnswerFailure: Error {
  case gone
  case unreachable(label: String)
  case unreadable
  case unpaired
  case refused

  var text: String {
    switch self {
    case .gone: "This request is no longer waiting for an answer."
    case .unreachable(let label): "Couldn't reach \(label). Your answer may not have arrived."
    case .unreadable: "Open Taskflow once, then the buttons work on the locked screen."
    case .unpaired: "This device is no longer paired. Open Taskflow to pair it again."
    case .refused: "Taskflow didn't accept the answer. Open the chat to answer."
    }
  }

  /// Pressing the button again can help.
  var canRetry: Bool {
    if case .unreachable = self { true } else { false }
  }
}

struct PairedMachine {
  let label: String
  let origin: String
  let token: String

  /// The saved machine this pairing belongs to. JavaScript saves them all as one Keychain item
  /// through expo-secure-store: `src/native/secure-store.ts`, `src/lib/machines.ts`.
  static func find(device: String) throws(PushAnswerFailure) -> PairedMachine {
    let key = Data("taskflow.machines.v1".utf8)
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
    if status == errSecItemNotFound { throw .unpaired }
    guard status == errSecSuccess, let data = item as? Data else { throw .unreadable }
    let machines = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] ?? []
    for machine in machines {
      guard let origin = machine["origin"] as? String, let token = machine["token"] as? String,
        // The pairing's public ID is the part of the token before the dot.
        token.prefix(while: { $0 != "." }) == device
      else { continue }
      return PairedMachine(
        label: machine["label"] as? String ?? "your computer", origin: origin, token: token)
    }
    throw .unpaired
  }
}

/// Sends one answer and tries again while the computer can't be reached. The caller limits the
/// time by cancelling.
final class PushAnswerSender: NSObject, URLSessionTaskDelegate {
  private static let attemptSeconds: TimeInterval = 8
  private static let pause = Duration.seconds(2)
  /// Tailscale may still be connecting.
  private static let retried: Set<URLError.Code> = [
    .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .networkConnectionLost,
    .notConnectedToInternet, .secureConnectionFailed, .timedOut,
  ]

  /// Nil when the agent got the answer.
  func send(_ answer: PushAnswer) async -> PushAnswerFailure? {
    do {
      let machine = try PairedMachine.find(device: answer.device)
      let status = try await post(answer, to: machine)
      switch status {
      case 200: return nil
      case 401: return .unpaired
      case 409: return .gone
      // Tailscale answers for a Taskflow that isn't running.
      case 500...: return .unreachable(label: machine.label)
      default: return .refused
      }
    } catch {
      return error
    }
  }

  private func post(
    _ answer: PushAnswer, to machine: PairedMachine
  ) async throws(PushAnswerFailure) -> Int {
    guard let url = URL(string: machine.origin + "/api/mobile/requests/answer"),
      let body = try? JSONEncoder().encode([
        "sessionId": answer.sessionId, "requestId": answer.requestId, "decision": answer.decision,
      ])
    else { throw .refused }
    var request = URLRequest(url: url, timeoutInterval: Self.attemptSeconds)
    request.httpMethod = "POST"
    request.httpBody = body
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(machine.token)", forHTTPHeaderField: "Authorization")
    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    while !Task.isCancelled {
      do {
        let (_, response) = try await session.data(for: request)
        return (response as? HTTPURLResponse)?.statusCode ?? 0
      } catch {
        guard let code = (error as? URLError)?.code, Self.retried.contains(code) else { break }
      }
      try? await Task.sleep(for: Self.pause)
    }
    throw .unreachable(label: machine.label)
  }

  /// The token is for this computer only.
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
