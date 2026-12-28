import AVFoundation

/// The input tap only copies channel zero. Conversion, batching and the final
/// drain share one queue so "recorded" cannot overtake the last PCM block.
final class SpeechPCM {
  private let queue = DispatchQueue(label: "com.hiharness.dictation.pcm")
  private let input: AVAudioFormat
  private let converter: AVAudioConverter
  private let emit: (String?) -> Void
  private var bytes = Data()
  private var failed = false

  init?(inputRate: Double, rate: Int, emit: @escaping (String?) -> Void) {
    guard [16000, 24000].contains(rate),
          let input = AVAudioFormat(standardFormatWithSampleRate: inputRate, channels: 1),
          let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(rate),
                                     channels: 1, interleaved: false),
          let converter = AVAudioConverter(from: input, to: output) else { return nil }
    self.input = input
    self.converter = converter
    self.emit = emit
    converter.primeMethod = .none
  }

  func append(_ buffer: AVAudioPCMBuffer) {
    guard let channel = buffer.floatChannelData?[0], buffer.frameLength > 0,
          let copy = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: buffer.frameLength),
          let target = copy.floatChannelData?[0] else {
      queue.async { self.fail() }
      return
    }
    copy.frameLength = buffer.frameLength
    if buffer.stride == 1 {
      target.update(from: channel, count: Int(buffer.frameLength))
    } else {
      for index in 0..<Int(buffer.frameLength) { target[index] = channel[index * buffer.stride] }
    }
    queue.async { self.convert(copy) }
  }

  private func fail() {
    guard !failed else { return }
    failed = true
    emit(nil)
  }

  private func convert(_ buffer: AVAudioPCMBuffer?) {
    guard !failed else { return }
    let format = converter.outputFormat
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096) else {
      return fail()
    }
    var next = buffer
    while true {
      var error: NSError?
      let status = converter.convert(to: output, error: &error) { _, state in
        if let chunk = next {
          next = nil
          state.pointee = .haveData
          return chunk
        }
        state.pointee = buffer == nil ? .endOfStream : .noDataNow
        return nil
      }
      guard status != .error, let samples = output.int16ChannelData?[0] else { return fail() }
      if output.frameLength > 0 {
        bytes.append(UnsafeRawPointer(samples).assumingMemoryBound(to: UInt8.self),
                     count: Int(output.frameLength) * 2)
      }
      if bytes.count >= Int(format.sampleRate) / 3 { flush() }
      if status != .haveData || output.frameLength == 0 { return }
    }
  }

  private func flush() {
    if bytes.isEmpty { return }
    emit(bytes.base64EncodedString())
    bytes.removeAll(keepingCapacity: true)
  }

  func finish(_ done: @escaping () -> Void) {
    queue.async {
      self.convert(nil)
      if !self.failed {
        self.flush()
        done()
      }
    }
  }
}
