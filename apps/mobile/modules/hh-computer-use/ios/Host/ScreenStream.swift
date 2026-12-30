#if canImport(ScreenCaptureKit) && compiler(>=6.4)
import ScreenCaptureKit
import ImageIO

@available(iOS 27.0, *)
final class ScreenStream: NSObject, SCContentSharingPickerObserver, SCStreamOutput, SCStreamDelegate {
  private let id: UUID
  private let store: CaptureStore
  private let producer: FrameProducer
  private let queue = DispatchQueue(label: "HhComputerUse.video")
  private var stream: SCStream?
  private var stopped = false

  init(store: CaptureStore, session: CaptureSession) {
    self.id = session.id
    self.store = store
    // This runs inside the host app, outside the broadcast extension's process budget.
    producer = FrameProducer(store: store, id: session.id, limit: .max)
  }

  func present() throws {
    let picker = SCContentSharingPicker.shared
    guard picker.isAvailable else { throw CaptureError.unavailable }
    picker.add(self)
    picker.isActive = true
    picker.present()
  }

  func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                            for stream: SCStream?) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.stopped, self.stream == nil else { return }
      let config = SCStreamConfiguration()
      config.capturesAudio = false
      let capture = SCStream(filter: filter, configuration: config, delegate: self)
      self.stream = capture
      do {
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
        capture.startCapture { [weak self] error in
          DispatchQueue.main.async {
            guard let self, !self.stopped else { return }
            guard error == nil else { return self.stop() }
            do {
              try self.store.update {
                guard $0.id == self.id else { throw CaptureError.denied }
                try $0.begin()
              }
              try self.producer.listen { [weak self] in self?.stop() }
            } catch { self.stop() }
          }
        }
      } catch { self.stop() }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
              of type: SCStreamOutputType) {
    guard type == .screen else { return }
    producer.receive(sampleBuffer) {
      let info = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]]
      let orientation = info?.first?[.videoOrientation] as? NSNumber
      return CGImagePropertyOrientation(rawValue: orientation?.uint32Value ?? 1) ?? .up
    }
  }

  func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
    DispatchQueue.main.async { [weak self] in self?.stop() }
  }
  func contentSharingPickerStartDidFailWithError(_ error: Error) {
    DispatchQueue.main.async { [weak self] in self?.stop() }
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    DispatchQueue.main.async { [weak self] in self?.stop() }
  }

  func stop() {
    guard !stopped else { return }
    stopped = true
    SCContentSharingPicker.shared.remove(self)
    SCContentSharingPicker.shared.isActive = false
    stream?.stopCapture(completionHandler: nil)
    stream = nil
    _ = try? store.update {
      guard $0.id == id else { throw CaptureError.denied }
      try $0.change(to: .stopped)
    }
  }
}
#endif
