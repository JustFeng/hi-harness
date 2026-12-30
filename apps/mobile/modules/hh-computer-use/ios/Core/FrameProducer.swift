import CoreMedia
import ImageIO

// Only frame requests encode pixels. A hardware session also checks for rotation.
final class FrameProducer {
  private let store: CaptureStore
  private let id: UUID
  private let limit: Int
  private let lock = NSLock()
  private var pending: CaptureSession?
  private var observation: CaptureObservation?
  private var lastRequest: UUID?
  private var watchGeometry = false
  private var lastGeometry: [Int]?
  private let video = PreviewVideoEncoder()
  private var releaseVideo = false
  private var baseline: (seq: Int, hash: Int, codec: String?)?

  init(store: CaptureStore, id: UUID, limit: Int = FrameEncoder.budget) {
    self.store = store
    self.id = id
    self.limit = limit
  }

  func listen(onStop: @escaping () -> Void) throws {
    func reload(_ producer: FrameProducer) {
      guard let session = try? producer.store.read(), session.id == producer.id,
            session.phase != .stopped else {
        producer.observation = nil
        return onStop()
      }
      producer.lock.lock()
      defer { producer.lock.unlock() }
      if session.phase != .running || session.preview == nil { producer.releaseVideo = true }
      producer.watchGeometry = session.phase == .running && session.watchGeometry == true
      if session.phase == .running, let request = session.request, request.id != producer.lastRequest {
        producer.pending = session
        producer.lastRequest = request.id
      } else if session.request == nil || session.phase != .running {
        producer.pending = nil
      }
    }
    observation = try CaptureObservation(CaptureStore.changed) { [weak self] in
      if let self { reload(self) }
    }
    reload(self)
  }

  // Both capture APIs supply video on a serial queue. Do not retain or enqueue the sample.
  func receive(_ sample: CMSampleBuffer, orientation: () -> CGImagePropertyOrientation) {
    lock.lock()
    let requested = pending
    pending = nil
    let watching = watchGeometry
    let release = releaseVideo
    releaseVideo = false
    lock.unlock()
    if release { video.reset() }
    guard watching || requested != nil else { return }
    let direction = orientation()
    if watching, let buffer = CMSampleBufferGetImageBuffer(sample) {
      let geometry = [CVPixelBufferGetWidth(buffer), CVPixelBufferGetHeight(buffer), Int(direction.rawValue)]
      if let previous = lastGeometry, previous != geometry {
        // Also invalidate a gesture in progress, including a 180-degree rotation.
        do {
          try store.update {
            guard $0.id == id, $0.phase == .running else { throw CaptureError.denied }
            $0.revision = UUID()
            $0.request = nil
          }
          lastGeometry = geometry
        } catch { /* Retry on the next sample. */ }
        return
      }
      lastGeometry = geometry
    }
    guard let requested else { return }
    autoreleasepool {
      do {
        guard try store.read().matchesCapture(requested), CMSampleBufferDataIsReady(sample),
              let buffer = CMSampleBufferGetImageBuffer(sample) else { throw CaptureError.denied }
        let preview = requested.request?.preview
        let hash = try preview.map {
          try FrameEncoder.fingerprint(buffer, orientation: direction, settings: $0.settings)
        }
        let continuous = baseline != nil && preview?.previousSeq == baseline?.seq &&
          preview?.codec == baseline?.codec
        let force = preview?.forceKeyFrame == true
        if preview != nil && !continuous { video.reset() }
        let unchanged = continuous && !force && hash == baseline?.hash
        let frame = try FrameEncoder.encode(buffer, orientation: direction, for: requested,
                                            limit: limit, unchanged: unchanged, video: video,
                                            pts: sample.presentationTimeStamp)
        try store.publish(frame, sessionID: id)
        if let preview, let hash { baseline = (preview.frameSeq, hash, preview.codec) }
      } catch {
        if requested.request?.preview != nil { video.reset() }
        // A cancelled or replaced request must not disturb the next one.
        _ = try? store.update {
          guard $0.matchesCapture(requested) else { throw CaptureError.denied }
          $0.request = nil
        }
      }
    }
  }
}
