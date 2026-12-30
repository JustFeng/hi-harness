import UIKit
import notify

enum KeyboardAction: String, Codable {
  case insert, newline, deleteBackward = "delete_backward"

  @MainActor
  func apply(_ text: String, to proxy: UIKeyInput) {
    switch self {
    case .insert: proxy.insertText(text)
    case .newline: proxy.insertText("\n")
    case .deleteBackward: proxy.deleteBackward()
    }
  }
}

enum KeyboardResult: String, Codable {
  case delivered, unavailable, busy, cancelled, timeout
  case secureField = "secure_field_hint"
  case fullAccessRequired = "full_access_required"
  case unknown = "delivery_unknown"
}

// A single protected slot bounds the queue. Claiming removes the text before calling UIKit.
// If the extension dies after claiming, the host must not retry blindly through another input path.
struct KeyboardInput {
  static let pending = "com.hiharness.mobile.cua.keyboard.pending"
  static let ready = "com.hiharness.mobile.cua.keyboard.ready"
  static let denied = "com.hiharness.mobile.cua.keyboard.denied"
  let store: CaptureStore

  struct Heartbeat: Codable {
    let activation: UUID
    let date: Date
    let active: Bool
    let secure: Bool

    var fresh: Bool { (0..<2.5).contains(-date.timeIntervalSinceNow) }
  }

  private struct Slot: Codable {
    let id: UUID
    let expires: Date
    var state: State

    enum State: Codable {
      case pending(activation: UUID, revision: UUID, action: KeyboardAction, text: String)
      case claimed
      case answer(KeyboardResult)
    }
  }

  private var statusURL: URL { store.directory.appendingPathComponent("keyboard-status.plist") }
  private var slotURL: URL { store.directory.appendingPathComponent("keyboard-input.plist") }

  func heartbeat() -> Heartbeat? {
    guard let data = try? Data(contentsOf: statusURL) else { return nil }
    return try? PropertyListDecoder().decode(Heartbeat.self, from: data)
  }

  func publish(_ value: Heartbeat) throws {
    try store.locked {
      if !value.active && heartbeat()?.activation != value.activation { return }
      try PropertyListEncoder().encode(value).write(to: statusURL, options: [.atomic, .completeFileProtection])
    }
  }

  private func read() throws -> Slot? {
    guard FileManager.default.fileExists(atPath: slotURL.path) else { return nil }
    return try PropertyListDecoder().decode(Slot.self, from: Data(contentsOf: slotURL))
  }

  private func write(_ slot: Slot) throws {
    try PropertyListEncoder().encode(slot).write(to: slotURL, options: [.atomic, .completeFileProtection])
  }

  func enqueue(id: UUID, revision: UUID, action: KeyboardAction, text: String,
               expires: Date) throws -> KeyboardResult? {
    let result: KeyboardResult? = try store.locked {
      let session = try store.read()
      guard session.enabled, session.phase == .running, revision == session.revision,
            let live = heartbeat(), live.fresh, live.active else { return .unavailable }
      guard !live.secure else { return .secureField }
      if let slot = try read(), slot.expires > Date() { return .busy }
      try write(Slot(id: id, expires: expires, state: .pending(
        activation: live.activation, revision: revision, action: action, text: text
      )))
      return nil
    }
    if result == nil { notify_post(Self.pending) }
    return result
  }

  @MainActor
  func receive(activation: UUID, secure: Bool, apply: (KeyboardAction, String) -> Void) throws {
    // A notification can be lost or repeated. Avoid taking a lock on idle fallback ticks.
    guard FileManager.default.fileExists(atPath: slotURL.path) else { return }
    let claimed: Slot? = try store.locked {
      guard var slot = try read(),
            case let .pending(target, revision, _, _) = slot.state else { return nil }
      let session = try store.read()
      guard slot.expires > Date(), session.enabled, session.phase == .running,
            session.revision == revision, activation == target, !secure else {
        slot.state = .answer(secure ? .secureField : .cancelled)
        try write(slot)
        notify_post(Self.ready)
        return nil
      }
      let command = slot
      slot.state = .claimed
      try write(slot)
      return command
    }
    guard var slot = claimed, case let .pending(_, _, action, text) = slot.state else { return }
    apply(action, text)
    try store.locked {
      guard try read()?.id == slot.id else { return }
      slot.state = .answer(.delivered)
      try write(slot)
    }
    notify_post(Self.ready)
  }

  func takeReply(id: UUID, ending: KeyboardResult? = nil) throws -> KeyboardResult? {
    try store.locked {
      guard let slot = try read(), slot.id == id else { return ending == nil ? nil : .unknown }
      let result: KeyboardResult
      switch slot.state {
      case let .answer(answer): result = answer
      case .claimed:
        guard ending != nil else { return nil }
        result = .unknown
      case .pending:
        guard let ending else { return nil }
        result = ending
      }
      try FileManager.default.removeItem(at: slotURL)
      return result
    }
  }
}
