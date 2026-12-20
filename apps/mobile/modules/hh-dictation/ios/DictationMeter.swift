import Foundation

/// Accumulate mean square over audio time, independent of the tap buffer size.
struct DictationMeter {
  private var energy: Double = 0
  private var elapsed: TimeInterval = 0

  mutating func append(rms: Float, duration: TimeInterval) -> Float? {
    energy += Double(rms) * Double(rms) * duration
    elapsed += duration
    guard elapsed >= 0.06 else { return nil }
    // Map -56...-10 dBFS onto the visible range. Silence stays flat.
    let db = 10 * log10(max(energy / elapsed, 1e-12))
    energy = 0
    elapsed = 0
    return Float(min(1, max(0, (db + 56) / 46)))
  }
}
