import Foundation
import Darwin
import notify

enum SharingPhase: String, Codable {
  case running, paused, takeover, stopped
}

struct FrameRequest: Codable, Equatable {
  let id: UUID
  let expires: Date
  let quality: Double
  var shortEdge: Int?
  var grayscale: Bool?
  var preview: PreviewTicket?
}

struct CapturedFrame: Codable {
  let requestID: UUID
  let jpeg: Data
  let width: Int
  let height: Int
  let pointWidth: Int
  let pointHeight: Int
  let orientation: UInt32
  var capturedAt = Int(Date().timeIntervalSince1970 * 1000)
  var video: VideoPacket?
}

struct VideoPacket: Codable {
  let codec: String
  let keyFrame: Bool
  let ptsUs: Int64
  let data: Data
}

struct CaptureSession: Codable, Equatable {
  var enabled = false
  var id = UUID()
  var revision = UUID()
  var phase = SharingPhase.stopped
  var armedUntil: Date?
  var pointWidth = 0
  var pointHeight = 0
  var keepAwake: Bool?
  var preview: PreviewSettings?
  var watchGeometry: Bool?
  var request: FrameRequest?

  var shouldPreventSleep: Bool {
    enabled && phase == .running && keepAwake != false
  }

  // Display preferences can change during a request without invalidating a CUA observation.
  func matchesCapture(_ other: CaptureSession) -> Bool {
    id == other.id && revision == other.revision && phase == .running && enabled && request == other.request
  }

  // Only the host's consent UI can arm a new session. A system picker must then start it.
  mutating func begin(at date: Date = Date()) throws {
    guard enabled, let armedUntil, date < armedUntil, phase == .stopped else { throw CaptureError.denied }
    self.armedUntil = nil
    phase = .running
    revision = UUID()
  }

  mutating func change(to next: SharingPhase) throws {
    if next == .stopped {
      self = CaptureSession(enabled: enabled, keepAwake: keepAwake)
      return
    }
    guard phase != .stopped else { throw CaptureError.denied }
    guard phase != next else { return }
    request = nil
    phase = next
    revision = UUID()
  }
}

enum CaptureError: Error {
  case denied, unavailable, invalidFrame, memoryLimit
}

// Notifications contain no data. The protected, atomically replaced files are authoritative.
final class CaptureObservation {
  private var token: Int32 = 0

  init(_ name: String, handler: @escaping () -> Void) throws {
    guard notify_register_dispatch(name, &token, .main, { _ in handler() }) == NOTIFY_STATUS_OK
    else { throw CaptureError.unavailable }
  }

  deinit { notify_cancel(token) }
}

struct CaptureStore {
  static let changed = "com.hiharness.mobile.cua.changed"
  static let ready = "com.hiharness.mobile.cua.ready"
  let directory: URL

  static func shared() throws -> CaptureStore {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "HHCUAAppGroup") as? String,
          let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { throw CaptureError.unavailable }
    return CaptureStore(directory: root)
  }

  private var stateURL: URL { directory.appendingPathComponent("session.plist") }
  private var frameURL: URL { directory.appendingPathComponent("frame.plist") }

  func read() throws -> CaptureSession {
    guard FileManager.default.fileExists(atPath: stateURL.path) else { return CaptureSession() }
    return try PropertyListDecoder().decode(CaptureSession.self, from: Data(contentsOf: stateURL))
  }

  // The app, intents and upload extension can race. Never hold this lock during encoding.
  func locked<T>(_ body: () throws -> T) throws -> T {
    let fd = open(directory.appendingPathComponent("session.lock").path, O_CREAT | O_RDWR, 0o600)
    guard fd >= 0 else { throw CaptureError.unavailable }
    defer { close(fd) }
    guard flock(fd, LOCK_EX) == 0 else { throw CaptureError.unavailable }
    defer { flock(fd, LOCK_UN) }
    return try body()
  }

  @discardableResult
  func update(_ edit: (inout CaptureSession) throws -> Void) throws -> CaptureSession {
    let next = try locked {
      var session = try read()
      try edit(&session)
      try PropertyListEncoder().encode(session).write(to: stateURL, options: .atomic)
      if session.request == nil && FileManager.default.fileExists(atPath: frameURL.path) {
        try FileManager.default.removeItem(at: frameURL)
      }
      return session
    }
    notify_post(Self.changed)
    return next
  }

  func publish(_ frame: CapturedFrame, sessionID: UUID) throws {
    let data = try PropertyListEncoder().encode(frame)
    try locked {
      let session = try read()
      guard session.id == sessionID, session.phase == .running,
            let request = session.request, request.id == frame.requestID,
            request.expires > Date() else { throw CaptureError.denied }
      try data.write(to: frameURL, options: [.atomic, .completeFileProtection])
    }
    notify_post(Self.ready)
  }

  func consume(_ request: FrameRequest) throws -> CapturedFrame {
    let frame = try locked {
      let session = try read()
      guard session.phase == .running, request == session.request, request.expires > Date()
      else { throw CaptureError.denied }
      let frame = try PropertyListDecoder().decode(CapturedFrame.self, from: Data(contentsOf: frameURL))
      guard frame.requestID == request.id else { throw CaptureError.denied }
      try FileManager.default.removeItem(at: frameURL)
      return frame
    }
    return frame
  }
}
