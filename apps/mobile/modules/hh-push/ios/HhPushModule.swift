import CryptoKit
import ExpoModulesCore
import Foundation
import UIKit
import UserNotifications

private let registration = Notification.Name("HhPushRegistration")

func fingerprint(_ value: String) -> String {
  SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
}

public final class HhPushSubscriber: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
  }

  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
    let token = data.map { String(format: "%02x", $0) }.joined()
    PushEnrollment.deviceToken = token
    NotificationCenter.default.post(name: registration, object: token)
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    PushEnrollment.deviceToken = nil
    NotificationCenter.default.post(name: registration, object: nil)
  }

  public func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }
}

public final class HhPushModule: Module {
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("HhPush")
    Events("registration")

    OnStartObserving { [weak self] in
      self?.observer = NotificationCenter.default.addObserver(
        forName: registration, object: nil, queue: .main
      ) { [weak self] result in
        if let token = result.object as? String {
          let defaults = UserDefaults.standard
          let key = "hh.push.installationId"
          let installation = defaults.string(forKey: key) ?? UUID().uuidString
          defaults.set(installation, forKey: key)
          self?.sendEvent("registration", [
            "token": token, "fingerprint": fingerprint(token),
            "installationId": installation, "appId": Bundle.main.bundleIdentifier ?? ""
          ])
        } else {
          self?.sendEvent("registration", ["failed": true])
        }
      }
    }
    OnStopObserving { [weak self] in
      if let observer = self?.observer {
        NotificationCenter.default.removeObserver(observer)
        self?.observer = nil
      }
    }

    AsyncFunction("permission") { (prompt: Bool) async throws -> String in
      let center = UNUserNotificationCenter.current()
      var settings = await center.notificationSettings()
      if settings.authorizationStatus == .notDetermined {
        guard prompt else { return "unknown" }
        _ = try await center.requestAuthorization(options: [.alert, .sound])
        settings = await center.notificationSettings()
      }
      // iOS chooses the presentation style, including quiet delivery.
      switch settings.authorizationStatus {
      case .authorized, .provisional, .ephemeral: return "allowed"
      case .notDetermined: return "unknown"
      default: return "denied"
      }
    }

    AsyncFunction("register") {
      UIApplication.shared.registerForRemoteNotifications()
    }.runOnQueue(.main)

    AsyncFunction("authorize") { (host: String, device: String, token: String, kinds: [String]) async throws in
      try await PushEnrollment.shared.authorize(host: host, device: device, token: token, kinds: kinds)
    }

    AsyncFunction("mute") { (host: String, device: String) async throws in
      try await PushEnrollment.shared.authorize(host: host, device: device, token: nil, kinds: [], action: .mute)
    }

    AsyncFunction("revoke") { (host: String, device: String) async throws in
      try await PushEnrollment.shared.authorize(host: host, device: device, token: nil, kinds: [], action: .revoke)
    }

    AsyncFunction("clearDelivered") { (deviceId: String) async in
      let center = UNUserNotificationCenter.current()
      let binding = fingerprint(deviceId)
      let ids = await center.deliveredNotifications().compactMap { item in
        item.request.content.userInfo["hhBinding"] as? String == binding ? item.request.identifier : nil
      }
      center.removeDeliveredNotifications(withIdentifiers: ids)
    }
  }
}
