import ActivityKit
import Foundation

@available(iOS 16.2, *)
struct SharingAttributes: ActivityAttributes {
  let sessionID: UUID
  struct ContentState: Codable, Hashable {
    let phase: SharingPhase
    let pending: Bool
    let connected: Bool
    let estop: Bool
  }

  static func content(_ session: CaptureSession, connected: Bool, estop: Bool) -> ActivityContent<ContentState> {
    let state = ContentState(phase: session.phase, pending: session.armedUntil != nil,
                             connected: connected, estop: estop)
    return ActivityContent(state: state, staleDate: session.armedUntil)
  }

  // Request synchronously after disclosure, while the app is still active. By the
  // time the picker starts capture the app can already be in the background.
  static func start(_ session: CaptureSession, connected: Bool, estop: Bool) throws {
    guard session.enabled, session.phase != .stopped || session.armedUntil != nil else { return }
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { throw ActivityAuthorizationError.denied }
    if Activity<Self>.activities.contains(where: { $0.attributes.sessionID == session.id }) { return }
    _ = try Activity.request(attributes: Self(sessionID: session.id),
                             content: content(session, connected: connected, estop: estop))
  }

  static func diagnostic(_ error: Error) -> String {
    if let failure = error as? ActivityAuthorizationError {
      return ["ActivityAuthorizationError.\(failure)", failure.failureReason,
              failure.recoverySuggestion].compactMap { $0 }.joined(separator: " ")
    }
    return error.localizedDescription
  }

  @MainActor
  static func sync(_ session: CaptureSession, connected: Bool, estop: Bool) async {
    let content = content(session, connected: connected, estop: estop)
    for activity in Activity<Self>.activities {
      if activity.attributes.sessionID != session.id || (session.phase == .stopped && !content.state.pending) {
        await activity.end(nil, dismissalPolicy: .immediate)
      } else if activity.content.state != content.state {
        await activity.update(content)
      }
    }
  }
}

// LiveActivityIntent executes in the app process. Keep the emergency path independent of JS.
public enum SharingControl {
  #if !CUA_WIDGET
  static let hardware: HardwareHidTransport = BleHidGattTransport()
  #endif

  static func apply(_ action: String, to session: inout CaptureSession, expectedRevision: String?) throws {
    guard session.enabled else { throw CaptureError.denied }
    if let expectedRevision {
      guard session.revision.uuidString == expectedRevision,
            session.phase == .running || session.phase == .paused else { throw CaptureError.denied }
    }
    switch action {
    case "pause":
      // A local pause takes ownership even if the current connection paused first.
      if expectedRevision == nil && session.phase == .paused { session.revision = UUID() }
      try session.change(to: .paused)
    case "resume": try session.change(to: .running)
    case "takeover": try session.change(to: .takeover)
    case "stop": try session.change(to: .stopped)
    default: throw CaptureError.denied
    }
  }

  static func change(_ action: String, store: CaptureStore, expectedRevision: String? = nil,
                     emergencyStop: () -> Void) throws -> CaptureSession {
    let stopping = ["pause", "takeover", "stop"].contains(action)
    // Never delay a local stop on the store lock. Remote requests must first
    // prove they still own the current revision before touching the hardware.
    if stopping && expectedRevision == nil { emergencyStop() }
    let session = try store.update { session in
      try apply(action, to: &session, expectedRevision: expectedRevision)
    }
    if stopping && expectedRevision != nil { emergencyStop() }
    return session
  }

  @MainActor
  @discardableResult
  public static func perform(_ action: String, expectedRevision: String? = nil) async throws -> String {
    let store = try CaptureStore.shared()
    let session = try change(action, store: store, expectedRevision: expectedRevision) {
      #if !CUA_WIDGET
      hardware.emergencyStop()
      #endif
    }
    #if !CUA_WIDGET
    if action == "resume", expectedRevision == nil, hardware.status.connected, hardware.status.estop {
      hardware.send(HidCommand(.resume), allowed: {
        (try? store.read().revision) == session.revision
      }) { _ in }
    }
    if #available(iOS 17.0, *) {
      await SharingAttributes.sync(session, connected: hardware.status.connected, estop: hardware.status.estop)
    }
    #endif
    return session.revision.uuidString
  }
}
