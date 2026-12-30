import Foundation

// Scoped to the paired session's observer. All calls and Darwin callbacks run on the main queue.
final class KeyboardHost {
  private let input: KeyboardInput
  private var observations: [CaptureObservation] = []
  private var deniedAt: Date?
  private var waiting: (id: UUID, revision: UUID, timeout: DispatchWorkItem,
                        reply: (UUID, KeyboardResult) -> Void)?

  init(store: CaptureStore) {
    input = KeyboardInput(store: store)
    // A keyboard without Full Access can read the group but cannot write a heartbeat.
    // A notification is only a negative hint. It can never authorize input.
    if let denied = try? CaptureObservation(KeyboardInput.denied, handler: { [weak self] in
      self?.deniedAt = Date()
      self?.finish(.fullAccessRequired)
    }) {
      observations.append(denied)
    }
    if let ready = try? CaptureObservation(KeyboardInput.ready, handler: { [weak self] in
      self?.finish()
    }) {
      observations.append(ready)
    }
  }

  func status() -> [String: Any] {
    let last = input.heartbeat()
    var status: [String: Any] = ["active": false, "status": KeyboardResult.unavailable.rawValue]
    if let last { status["lastHeartbeat"] = last.date.timeIntervalSince1970 * 1000 }
    if let deniedAt, deniedAt > (last?.date ?? .distantPast), -deniedAt.timeIntervalSinceNow < 2.5 {
      status["fullAccess"] = false
      status["status"] = KeyboardResult.fullAccessRequired.rawValue
    } else if let last, last.fresh, last.active {
      status["fullAccess"] = true
      status["active"] = !last.secure
      status["status"] = last.secure ? KeyboardResult.secureField.rawValue : "active"
    }
    return status
  }

  func inject(_ text: String, action: KeyboardAction, revision: UUID, timeout: TimeInterval = 1.5,
              reply: @escaping (UUID, KeyboardResult) -> Void) {
    let id = UUID()
    guard waiting == nil else { return reply(id, .busy) }
    guard status()["fullAccess"] as? Bool != false else { return reply(id, .fullAccessRequired) }
    do {
      if let result = try input.enqueue(id: id, revision: revision, action: action, text: text,
                                        expires: Date().addingTimeInterval(timeout)) {
        return reply(id, result)
      }
    } catch {
      return reply(id, .unknown)
    }
    let job = DispatchWorkItem { [weak self] in
      guard self?.waiting?.id == id else { return }
      self?.finish(.timeout)
    }
    waiting = (id, revision, job, reply)
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: job)
  }

  func cancel(unless revision: UUID? = nil) {
    if waiting?.revision != revision { finish(.cancelled) }
  }

  private func finish(_ ending: KeyboardResult? = nil) {
    guard let waiting else { return }
    let result: KeyboardResult
    do {
      guard let answer = try input.takeReply(id: waiting.id, ending: ending) else { return }
      result = answer
    } catch {
      guard ending != nil else { return } // Recheck on timeout if the notification raced a write.
      result = .unknown
    }
    self.waiting = nil
    waiting.timeout.cancel()
    waiting.reply(waiting.id, result)
  }
}
