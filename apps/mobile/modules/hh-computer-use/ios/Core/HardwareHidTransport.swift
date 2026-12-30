import Foundation

// The bridge accepts only the HID subset. Device administration (e.g. clear_bonds)
// is deliberately not part of a remote session.
struct HidCommand {
  enum Kind: String {
    case tap, swipe, longPress = "long_press", down = "touch_down", move = "touch_move"
    case up = "touch_up", key, consumer, paste, ascii = "type_ascii", status, estop, resume
  }

  let kind: Kind
  let fields: [String: Any]
  let clipboard: String?

  init(_ kind: Kind) {
    self.kind = kind
    fields = [:]
    clipboard = nil
  }

  init?(_ input: [String: Any]) {
    guard let raw = input["cmd"] as? String, let kind = Kind(rawValue: raw) else { return nil }
    // Only a local SharingControl intent may construct an unlock command.
    guard kind != .resume else { return nil }
    var fields = input
    fields.removeValue(forKey: "cmd")
    var clipboard: String?
    switch kind {
    case .consumer:
      guard fields.count == 1, let usage = fields["usage"] as? String,
            ["vol_up", "vol_down", "power", "lock"].contains(usage) else { return nil }
    case .key:
      // ArduinoJson requires integer keycodes and modifier masks, including for chords.
      guard fields.keys.allSatisfy({ $0 == "keycode" || $0 == "modifiers" }),
            let code = fields["keycode"] as? NSNumber, let keycode = UInt8(exactly: code),
            (4...101).contains(keycode), let mask = (fields["modifiers"] ?? 0) as? NSNumber,
            let modifiers = UInt8(exactly: mask) else { return nil }
      fields = ["keycode": keycode, "modifiers": modifiers]
    case .ascii, .paste:
      guard fields.count == 1, let text = fields["text"] as? String,
            !text.isEmpty, text.utf16.count <= 1000 else { return nil }
      if kind == .paste {
        clipboard = text
        fields.removeAll()
      } else if !text.utf8.allSatisfy({ (32...126).contains($0) || [9, 10, 13].contains($0) }) {
        return nil
      }
    case .status, .estop, .resume:
      guard fields.isEmpty else { return nil }
    default:
      guard fields.keys.allSatisfy({ ["x", "y", "x1", "x2", "y1", "y2", "durationMs",
                                       "holdMs"].contains($0) }),
            fields.values.allSatisfy({ $0 is NSNumber }) else { return nil }
    }
    self.kind = kind
    self.fields = fields
    self.clipboard = clipboard
  }
}

struct HidStatus {
  var selectedId: String?
  var peripheralName: String?
  var connected = false
  var secure = false
  var touch = false
  var keyboard = false
  var estop = false
  var ready = false
  var busy = false
  var rssi: Int?
  var lastCommandLatencyMs: Int?
  var error: String? { didSet { errorDetail = nil } }
  // Keep localized system diagnostics on the phone, outside remote hardware receipts.
  var errorDetail: String?
  var scanning = false
  var devices: [[String: String]] = []

  // A command's result can describe a past failure even when the link is ready again.
  mutating func recordResult(_ failure: String?) {
    error = connected && ready && !estop ? nil : failure
  }

  var payload: [String: Any] {
    var data: [String: Any] = [
      "selected": selectedId != nil, "connected": connected, "ble_connected": connected,
      "secure": secure, "touch": touch, "keyboard": keyboard, "estop": estop,
      "ready": ready, "busy": busy, "scanning": scanning, "devices": devices
    ]
    data["selectedId"] = selectedId
    data["peripheralName"] = peripheralName
    data["rssi"] = rssi
    data["lastCommandLatencyMs"] = lastCommandLatencyMs
    data["error"] = error
    return data
  }
}

typealias HidCompletion = (String?) -> Void

// Owned by the app process, including LiveActivityIntent. All operations run on main.
protocol HardwareHidTransport: AnyObject {
  var status: HidStatus { get }
  var onChange: (() -> Void)? { get set }
  func setEnabled(_ enabled: Bool)
  func scan()
  func select(_ identifier: String?) throws
  func send(_ command: HidCommand, allowed: @escaping () -> Bool, completion: @escaping HidCompletion)
  func emergencyStop(completion: @escaping HidCompletion)
}

extension HardwareHidTransport {
  func emergencyStop() { emergencyStop { _ in } }
}

// The 12-byte v1 status is the inner payload of an authenticated GATT record.
struct HidReply {
  static let results = ["ok", "started", "invalid", "busy", "locked", "not_ready", "watchdog",
                        "send_failed", "bond_error", "overflow", "interrupted", "clearing", "storage_error"]
  let sequence: UInt32
  let result: String
  let ready, busy, estop, connected, touch, keyboard: Bool

  init?(_ data: Data) {
    let bytes = Array(data)
    guard bytes.count == 12, bytes[0] == 1, Int(bytes[11]) < Self.results.count,
          [1, 2, 3, 4, 9, 10].allSatisfy({ bytes[$0] <= 1 }) else { return nil }
    ready = bytes[1] == 1
    busy = bytes[2] == 1
    estop = bytes[3] == 1
    connected = bytes[4] == 1
    sequence = bytes[5...8].reversed().reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    touch = bytes[9] == 1
    keyboard = bytes[10] == 1
    result = Self.results[Int(bytes[11])]
  }
}

// One outstanding command. A write response is an ATT acknowledgement, not HID completion.
// Keep the next ASCII chunk local until firmware reports completion of the preceding one.
final class HidExchange {
  private struct Pending {
    let kind: HidCommand.Kind
    let sequence: UInt32
    let allowed: () -> Bool
    let completion: HidCompletion
    var remaining: String
  }

  private var pending: Pending?
  private var sequence = UInt32.random(in: 1...UInt32.max)
  private var timeout: DispatchWorkItem?
  private let limit: Int
  private let write: (Data) -> Void
  private let copy: (String) -> Void
  var busy: Bool { pending != nil }
  var stopping: Bool { pending?.kind == .estop }

  init(maxWriteLength: Int, copy: @escaping (String) -> Void, write: @escaping (Data) -> Void) {
    // The secure channel fragments whole records. Keep each JSON document intact.
    limit = min(244, maxWriteLength)
    self.copy = copy
    self.write = write
  }

  func send(_ command: HidCommand, allowed: @escaping () -> Bool = { true },
            completion: @escaping HidCompletion) {
    if command.kind == .estop {
      cancel("interrupted")
    } else if busy {
      return completion("busy")
    }
    guard allowed() else { return completion("cancelled") }
    sequence = sequence == UInt32.max ? 1 : sequence + 1
    var fields = command.fields
    fields["cmd"] = command.kind.rawValue
    if command.kind != .estop { fields["seq"] = sequence }
    var remaining = ""
    if command.kind == .ascii, let text = fields["text"] as? String {
      // 96 bytes before escaping is the firmware's text buffer limit. Use UTF-8
      // bytes rather than graphemes because CRLF is a single Swift Character.
      fields["text"] = ""
      guard let overhead = try? JSONSerialization.data(withJSONObject: fields).count else {
        return completion("invalid_action")
      }
      var size = overhead
      let bytes = text.utf8.prefix(96).prefix { byte in
        size += byte < 32 || byte == 34 || byte == 92 || byte == 47 ? 2 : 1
        return size <= limit
      }
      guard !bytes.isEmpty else { return completion("mtu_too_small") }
      fields["text"] = String(decoding: bytes, as: UTF8.self)
      remaining = String(decoding: text.utf8.dropFirst(bytes.count), as: UTF8.self)
    }
    guard let data = try? JSONSerialization.data(withJSONObject: fields), data.count <= limit else {
      return completion("mtu_too_small")
    }
    pending = Pending(kind: command.kind, sequence: sequence, allowed: allowed,
                      completion: completion, remaining: remaining)
    let current = sequence
    let job = DispatchWorkItem { [weak self] in
      guard self?.pending?.sequence == current else { return }
      self?.cancel("timeout")
    }
    timeout = job
    // The four-stage modifier sequence plus inter-key gap can take ~145 ms per byte.
    DispatchQueue.main.asyncAfter(deadline: .now() + (command.kind == .ascii ? 18 : 6), execute: job)
    if let text = command.clipboard { copy(text) }
    write(data)
  }

  func receive(_ reply: HidReply) {
    guard let operation = pending else { return }
    if operation.kind == .estop {
      guard reply.estop else { return }
    } else {
      if reply.estop && operation.kind != .resume && operation.kind != .status {
        return cancel("locked")
      }
      guard reply.sequence == operation.sequence else { return }
    }
    if reply.result == "started" {
      // A live contact stays active until a later move/up or the watchdog.
      guard operation.kind == .down || operation.kind == .move else { return }
    } else if reply.result != "ok" {
      return cancel(reply.result)
    } else if reply.busy && operation.kind != .status && operation.kind != .resume {
      // A link update may repeat last_seq with OK while a timed action is running.
      // Status and resume, however, publish just one snapshot, even during contact.
      return
    }
    clear()
    guard operation.allowed() else { return operation.completion("cancelled") }
    if !operation.remaining.isEmpty,
       let next = HidCommand(["cmd": "type_ascii", "text": operation.remaining]) {
      send(next, allowed: operation.allowed, completion: operation.completion)
    } else {
      operation.completion(nil)
    }
  }

  func cancel(_ error: String) {
    let callback = pending?.completion
    clear()
    callback?(error)
  }

  private func clear() {
    timeout?.cancel()
    timeout = nil
    pending = nil
  }
}
