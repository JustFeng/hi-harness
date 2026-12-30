import ReplayKit
import ImageIO

final class SampleHandler: RPBroadcastSampleHandler {
  private var sessionID: UUID?
  private var producer: FrameProducer?

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    do {
      let store = try CaptureStore.shared()
      let session = try store.update { try $0.begin() }
      sessionID = session.id
      let source = FrameProducer(store: store, id: session.id)
      producer = source
      try source.listen { [weak self] in self?.end() }
    } catch {
      end()
    }
  }

  override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
    guard sampleBufferType == .video else { return }
    producer?.receive(sampleBuffer) {
      let orientation = CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString,
                                        attachmentModeOut: nil) as? NSNumber
      return CGImagePropertyOrientation(rawValue: orientation?.uint32Value ?? 1) ?? .up
    }
  }

  private var systemPause: UUID?
  override func broadcastPaused() { systemPause = change(.paused)?.revision }
  override func broadcastResumed() {
    // A system resume must not silently undo a user's pause or takeover.
    guard let systemPause else { return }
    self.systemPause = nil
    _ = try? CaptureStore.shared().update {
      guard $0.id == sessionID, $0.revision == systemPause, $0.phase == .paused
      else { throw CaptureError.denied }
      try $0.change(to: .running)
    }
  }
  override func broadcastFinished() {
    producer = nil
    change(.stopped)
  }

  @discardableResult
  private func change(_ phase: SharingPhase) -> CaptureSession? {
    try? CaptureStore.shared().update {
      guard $0.id == sessionID, phase == .stopped || $0.phase == .running
      else { throw CaptureError.denied }
      try $0.change(to: phase)
    }
  }

  private func end() {
    change(.stopped)
    finishBroadcastWithError(NSError(domain: "HhBroadcast", code: 1, userInfo: [
      NSLocalizedDescriptionKey: "Screen sharing stopped. Start a new session in hi harness."
    ]))
  }
}
