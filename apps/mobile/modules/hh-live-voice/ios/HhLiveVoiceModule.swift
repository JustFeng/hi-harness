import AVFoundation
import ExpoModulesCore
import UIKit

// Only PCM crosses the bridge. The audio thread never touches JS or the network.
private final class InputQueue {
  private let lock = NSLock()
  private var input = Data()
  private var failed = false

  func append(_ data: Data?) {
    lock.lock()
    defer { lock.unlock() }
    guard let data, input.count + data.count <= 144_000 else { failed = true; return }
    input.append(data)
  }

  func read() throws -> String {
    lock.lock()
    defer { lock.unlock() }
    guard !failed else { throw VoiceError.input }
    let chunk = input.prefix(24_000)
    input.removeFirst(chunk.count)
    return chunk.base64EncodedString()
  }
}

private enum VoiceError: Error { case input, unavailable, invalidAudio, backlog }

public final class HhLiveVoiceModule: Module {
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var queue: InputQueue?
  private var owner: String?
  private var queuedFrames = 0
  private var generation = 0
  private var lastRead = Date()
  private var watchdog: Timer?
  private var observers: [NSObjectProtocol] = []
  private let playback = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!

  public func definition() -> ModuleDefinition {
    Name("HhLiveVoice")
    Function("uuid") { UUID().uuidString.lowercased() }
    AsyncFunction("permission") { (promise: Promise) in
      AVAudioSession.sharedInstance().requestRecordPermission { granted in promise.resolve(granted) }
    }.runOnQueue(.main)
    AsyncFunction("open") { (id: String) in try self.open(id) }.runOnQueue(.main)
    AsyncFunction("read") { (id: String) -> [String: Any] in
      guard id == self.owner, let queue = self.queue, self.engine?.isRunning == true else {
        throw VoiceError.unavailable
      }
      self.lastRead = Date()
      return ["pcm": try queue.read(), "playing": self.queuedFrames > 0]
    }.runOnQueue(.main)
    AsyncFunction("play") { (id: String, pcm: String) in
      try self.play(id, pcm: pcm)
    }.runOnQueue(.main)
    AsyncFunction("interrupt") { (id: String) in
      if id == self.owner { self.interrupt() }
    }.runOnQueue(.main)
    AsyncFunction("close") { (id: String) in
      if id == self.owner { self.close() }
    }.runOnQueue(.main)
    OnDestroy { [weak self] in DispatchQueue.main.async { self?.close() } }
  }

  private func open(_ id: String) throws {
    let session = AVAudioSession.sharedInstance()
    guard owner == nil, session.recordPermission == .granted,
          UIApplication.shared.applicationState == .active else { throw VoiceError.unavailable }
    owner = id
    do {
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
      try session.setActive(true)
      let engine = AVAudioEngine()
      let input = engine.inputNode
      let headset = session.currentRoute.inputs.contains { $0.portType == .bluetoothHFP }
      if !headset { try input.setVoiceProcessingEnabled(true) }
      let source = input.outputFormat(forBus: 0)
      guard source.sampleRate > 0, source.channelCount > 0,
            let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true),
            let converter = AVAudioConverter(from: source, to: target) else { throw VoiceError.input }
      if source.channelCount > 1 { converter.channelMap = [0] }
      let player = AVAudioPlayerNode()
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: playback)
      let queue = InputQueue()
      input.installTap(onBus: 0, bufferSize: 1024, format: source) { buffer, _ in
        let count = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 24_000 / source.sampleRate)) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: count) else { queue.append(nil); return }
        var consumed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, state in
          if consumed { state.pointee = .noDataNow; return nil }
          consumed = true
          state.pointee = .haveData
          return buffer
        }
        guard error == nil, let data = output.int16ChannelData else { queue.append(nil); return }
        queue.append(Data(bytes: data[0], count: Int(output.frameLength) * 2))
      }
      self.queue = queue
      self.engine = engine
      self.player = player
      try engine.start()
      self.lastRead = Date()
      watchdog = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
        guard let self else { return }
        if Date().timeIntervalSince(self.lastRead) > 8 { self.close() }
      }
      for name in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification, Notification.Name.AVAudioEngineConfigurationChange] {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: name == Notification.Name.AVAudioEngineConfigurationChange ? engine : nil, queue: .main) { [weak self] _ in
          if self?.owner == id { self?.close() }
        })
      }
    } catch {
      close()
      throw error
    }
  }

  private func play(_ id: String, pcm: String) throws {
    guard owner == id, let player, engine?.isRunning == true else { throw VoiceError.unavailable }
    guard let bytes = Data(base64Encoded: pcm), !bytes.isEmpty, bytes.count <= 96_000, bytes.count % 2 == 0 else {
      throw VoiceError.invalidAudio
    }
    let frames = bytes.count / 2
    guard queuedFrames + frames <= 72_000 else { throw VoiceError.backlog }
    guard let buffer = AVAudioPCMBuffer(pcmFormat: playback, frameCapacity: AVAudioFrameCount(frames)),
          let output = buffer.floatChannelData?[0] else { throw VoiceError.invalidAudio }
    buffer.frameLength = AVAudioFrameCount(frames)
    bytes.withUnsafeBytes { raw in
      for i in 0..<frames {
        output[i] = Float(raw.loadUnaligned(fromByteOffset: i*2, as: Int16.self)) / 32768
      }
    }
    queuedFrames += frames
    let current = generation
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      DispatchQueue.main.async {
        guard let self, self.generation == current else { return }
        self.queuedFrames -= frames
      }
    }
    if !player.isPlaying { player.play() }
  }

  private func interrupt() {
    generation += 1
    queuedFrames = 0
    player?.stop()
  }

  private func close() {
    guard owner != nil else { return }
    owner = nil
    watchdog?.invalidate()
    watchdog = nil
    observers.forEach { NotificationCenter.default.removeObserver($0) }
    observers.removeAll()
    interrupt()
    engine?.stop()
    engine?.inputNode.removeTap(onBus: 0)
    engine = nil
    player = nil
    queue = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
