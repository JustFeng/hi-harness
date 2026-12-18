import CryptoKit
import DeviceCheck
import Foundation
import Security
import UserNotifications

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

private enum EnrollmentError: Error { case unavailable, rejected, invalidDevice }

// The app signs a grant for the host it paired with. The sender never needs
// the login credential, private pairing keys or the unhashed device address.
@MainActor
final class PushEnrollment {
  static let shared = PushEnrollment()
  static var deviceToken: String?

  private let service = DCAppAttestService.shared
  private let network = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
  private var tail: Task<Void, Error>?

  enum Action: String { case bind, mute, revoke }

  // This key belongs to the phone, independently of the host and App Attest.
  private func preferenceKey(_ origin: String) throws -> Curve25519.Signing.PrivateKey {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: origin,
      kSecAttrService as String: "hi-harness.push.preferences",
    ]
    var lookup = query
    lookup[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(lookup as CFDictionary, &result)
    if status == errSecSuccess, let bytes = result as? Data {
      return try Curve25519.Signing.PrivateKey(rawRepresentation: bytes)
    }
    guard status == errSecItemNotFound else { throw EnrollmentError.unavailable }
    let key = Curve25519.Signing.PrivateKey()
    var item = query
    item[kSecValueData as String] = key.rawRepresentation
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw EnrollmentError.unavailable }
    return key
  }

  // Assertions for all paired hosts share an installation counter.
  func authorize(host: String, device: String, token: String?, kinds: [String], action: Action = .bind) async throws {
    let previous = tail
    let work = Task {
      _ = try? await previous?.value
      try await submit(host: host, device: device, token: token, kinds: kinds, action: action)
    }
    tail = work
    try await work.value
  }

  private func post(_ origin: String, _ path: String, _ body: [String: String]) async throws -> [String: Any] {
    guard let url = URL(string: origin + path), url.scheme == "https", url.host != nil,
          url.user == nil, url.password == nil, url.path == path, url.query == nil, url.fragment == nil
    else { throw EnrollmentError.unavailable }
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.httpMethod = "POST"
    request.httpBody = try JSONEncoder().encode(body)
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let (data, response) = try await network.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200,
          let fields = try JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { throw EnrollmentError.rejected }
    return fields
  }

  private func submit(host: String, device: String, token: String?, kinds: [String], action: Action) async throws {
    guard let origin = Bundle.main.object(forInfoDictionaryKey: "HHPushServiceOrigin") as? String,
          let topic = Bundle.main.bundleIdentifier, !device.isEmpty, (action == .bind) == (token != nil)
    else { throw EnrollmentError.unavailable }
    if let token {
      let settings = await UNUserNotificationCenter.current().notificationSettings()
      guard token == Self.deviceToken,
            [.authorized, .ephemeral, .provisional].contains(settings.authorizationStatus)
      else { throw EnrollmentError.invalidDevice }
    }
    let defaults = UserDefaults.standard
    let storage = "hh.push.attest." + fingerprint(origin)
    let signingKey = try preferenceKey(origin)
    let phoneKey = "phone." + signingKey.publicKey.rawRepresentation.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    var appleKey = defaults.string(forKey: storage)
    for attempt in 0...1 {
      var request = ["phoneKey": phoneKey]
      request["keyId"] = appleKey
      var response = try await post(origin, "/v1/push/challenge", request)
      guard let requiresApple = response["requireAppAttest"] as? Bool
      else { throw EnrollmentError.rejected }
      var key = phoneKey
      if requiresApple {
        guard service.isSupported else { throw EnrollmentError.unavailable }
        if appleKey == nil || (response["attest"] as? Bool == true &&
          defaults.string(forKey: storage + ".used") == appleKey) {
          appleKey = try await service.generateKey()
          defaults.set(appleKey, forKey: storage)
          request["keyId"] = appleKey
          response = try await post(origin, "/v1/push/challenge", request)
        }
        guard let id = appleKey, response["requireAppAttest"] as? Bool == true
        else { throw EnrollmentError.rejected }
        key = id
      }
      guard let challenge = response["challenge"] as? String, let attest = response["attest"] as? Bool
      else { throw EnrollmentError.rejected }
      var grant: [String: Any] = [
        "version": 1, "action": action.rawValue, "phoneKey": phoneKey,
        "audience": origin, "topic": topic, "host": host, "binding": fingerprint(device),
        "keyId": key, "challenge": challenge, "kinds": kinds,
      ]
      if let token {
        guard token == Self.deviceToken else { throw EnrollmentError.invalidDevice }
        grant["tokenHash"] = fingerprint(token)
      }
      let payload = try JSONSerialization.data(withJSONObject: grant, options: [.sortedKeys])
      let digest = Data(SHA256.hash(data: payload))
      let proof: Data
      do {
        if !requiresApple {
          proof = try signingKey.signature(for: Data("hh-push-preferences-v1\n".utf8) + payload)
        } else if attest {
          proof = try await service.attestKey(key, clientDataHash: digest)
          defaults.set(key, forKey: storage + ".used")
        } else {
          proof = try await service.generateAssertion(key, clientDataHash: digest)
        }
      } catch let error as DCError where error.code == .invalidKey && attempt == 0 {
        defaults.removeObject(forKey: storage)
        appleKey = nil
        continue
      }
      let result = try await post(origin, "/v1/push/bind", [
        "payload": payload.base64EncodedString(), "proof": proof.base64EncodedString(),
      ])
      guard result["ok"] as? Bool == true else { throw EnrollmentError.rejected }
      return
    }
    throw EnrollmentError.unavailable
  }
}
