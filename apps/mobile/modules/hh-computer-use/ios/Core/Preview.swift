import Foundation

enum PreviewQuality: String, Codable, CaseIterable {
  case low, balanced, high, original

  var compression: Double {
    switch self {
    case .low: return 0.32
    case .balanced: return 0.55
    case .high: return 0.78
    case .original: return 1.0
    }
  }
}

struct PreviewSettings: Codable, Equatable {
  enum Priority: String, Codable { case speed, quality }
  enum ColorMode: String, Codable { case color, grayscale }
  static let resolutions = [480, 540, 720, 1080]
  static let intervals = [5000, 3000, 2000, 1000, 500, 200]

  var id = UUID()
  var priority: Priority = .speed
  var resolution = 720
  var quality: PreviewQuality = .balanced
  var intervalMs = 1000
  var adaptive = true
  var colorMode: ColorMode = .color

  var compression: Double {
    colorMode == .grayscale && quality == .low ? 0.10 : quality.compression
  }

  var valid: Bool {
    Self.resolutions.contains(resolution) && Self.intervals.contains(intervalMs)
  }

  // Each step reduces one tier of clarity or cadence. Build only the ladder up to the user's cap.
  var ladder: [PreviewSettings] {
    var current = self
    var steps = [current]
    guard adaptive else { return steps }
    func reduceClarity() {
      while true {
        let previous = current
        if let lower = Self.resolutions.last(where: { $0 < current.resolution }) {
          current.resolution = lower
        }
        if let lower = PreviewQuality.allCases.prefix(while: { $0 != current.quality }).last {
          current.quality = lower
        }
        if previous == current { break }
        steps.append(current)
      }
    }
    if priority == .speed { reduceClarity() }
    for interval in Self.intervals.reversed() where interval > current.intervalMs {
      current.intervalMs = interval
      steps.append(current)
    }
    if priority == .quality { reduceClarity() }
    return steps
  }
}

struct PreviewTicket: Codable, Equatable {
  let settings: PreviewSettings
  let frameSeq: Int
  let previousSeq: Int?
  let skipped: Int
  let rttMs: Int
  var codec: String?
  var forceKeyFrame: Bool?

  func metadata(capturedAt: Int, unchanged: Bool) -> [String: Any] {
    [
      "frameSeq": frameSeq, "capturedAt": capturedAt, "ttlMs": max(3000, settings.intervalMs * 2),
      "unchanged": unchanged, "droppedOrSkippedCount": skipped + (unchanged ? 1 : 0),
      "currentResolution": settings.resolution, "currentQuality": settings.quality.rawValue,
      "currentColor": settings.colorMode.rawValue,
      "currentFps": 1000.0 / Double(settings.intervalMs), "intervalMs": settings.intervalMs,
      "rttMs": rttMs
    ]
  }
}

// Main-queue owned. Only an acknowledged image may serve as a baseline for a heartbeat.
struct PreviewController {
  private var levels: [PreviewSettings] = []
  private var level = 0
  private var healthy = 0
  private var skipped = 0
  private var sequence = 0
  private var acknowledged: Int?
  private var awaiting: Int?
  private var lastStart: Int?
  private var rttMs = 0

  mutating func configure(_ settings: PreviewSettings) {
    let sequence = self.sequence
    self = PreviewController()
    self.sequence = sequence
    levels = settings.ladder
  }

  func retryAfterMs(now: Int) -> Int {
    guard let lastStart else { return 0 }
    return max(0, lastStart + levels[level].intervalMs - now)
  }

  mutating func take(now: Int) -> PreviewTicket? {
    guard !levels.isEmpty, awaiting == nil, retryAfterMs(now: now) == 0 else { return nil }
    let settings = levels[level]
    if let lastStart {
      skipped += max(0, (now - lastStart) / settings.intervalMs - 1)
    }
    lastStart = now
    sequence += 1
    awaiting = sequence
    return PreviewTicket(settings: settings, frameSeq: sequence, previousSeq: acknowledged,
                         skipped: skipped, rttMs: rttMs)
  }

  @discardableResult
  mutating func finish(_ seq: Int, rtt: Int, accepted: Bool, unchanged: Bool = false) -> Bool {
    guard seq == awaiting, rtt >= 0 else { return false }
    awaiting = nil
    acknowledged = accepted ? seq : nil
    if !accepted || unchanged { skipped += 1 }
    rttMs = rtt
    let interval = levels[level].intervalMs
    if !accepted || rtt >= min(800, interval) {
      level = min(level + 1, levels.count - 1)
      healthy = 0
    } else if !unchanged && rtt <= min(300, interval / 2) {
      healthy += 1
      if healthy >= 4 {
        level = max(0, level - 1)
        healthy = 0
      }
    } else if !unchanged {
      healthy = 0
    }
    return true
  }

  mutating func cancel() {
    if awaiting != nil { skipped += 1 }
    awaiting = nil
    acknowledged = nil
  }
}
