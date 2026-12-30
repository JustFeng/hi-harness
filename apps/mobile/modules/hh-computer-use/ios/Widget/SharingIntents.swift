import AppIntents
#if !CUA_WIDGET
import HhComputerUse
#endif

@available(iOS 17.0, *)
struct PauseSharing: LiveActivityIntent {
  static var title: LocalizedStringResource = "Pause screen sharing"
  func perform() async throws -> some IntentResult {
    try await SharingControl.perform("pause")
    return .result()
  }
}

@available(iOS 17.0, *)
struct ResumeSharing: LiveActivityIntent {
  static var title: LocalizedStringResource = "Resume screen sharing"
  static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }
  func perform() async throws -> some IntentResult {
    try await SharingControl.perform("resume")
    return .result()
  }
}

@available(iOS 17.0, *)
struct TakeOverSharing: LiveActivityIntent {
  static var title: LocalizedStringResource = "Take over screen control"
  func perform() async throws -> some IntentResult {
    try await SharingControl.perform("takeover")
    return .result()
  }
}

@available(iOS 17.0, *)
struct StopSharing: LiveActivityIntent {
  static var title: LocalizedStringResource = "Stop screen sharing"
  func perform() async throws -> some IntentResult {
    try await SharingControl.perform("stop")
    return .result()
  }
}

#if !CUA_WIDGET
@available(iOS 17.0, *)
struct SharingShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(intent: PauseSharing(), phrases: ["Pause screen sharing in \(.applicationName)"],
                shortTitle: "Pause sharing", systemImageName: "pause.fill")
    AppShortcut(intent: ResumeSharing(), phrases: ["Resume screen sharing in \(.applicationName)"],
                shortTitle: "Resume sharing", systemImageName: "play.fill")
    AppShortcut(intent: StopSharing(), phrases: ["Stop screen sharing in \(.applicationName)"],
                shortTitle: "Stop sharing", systemImageName: "stop.fill")
  }
}
#endif
