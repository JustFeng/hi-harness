import Accelerate
import AVFoundation
import Speech
import UIKit

/// The audio tap runs on an audio thread. Switching requests must not race
/// append() with endAudio() or leave the microphone without a destination.
private final class AudioFeed {
  private let lock = NSLock()
  private var destination: SFSpeechAudioBufferRecognitionRequest?

  private var pauseHandler: (() -> Void)?
  private var silence: TimeInterval = 0

  func onPause(_ handler: @escaping () -> Void) {
    lock.lock()
    pauseHandler = handler
    lock.unlock()
  }

  func append(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    defer { lock.unlock() }
    destination?.append(buffer)
    guard let pauseHandler, let channel = buffer.floatChannelData?[0],
          buffer.frameLength > 0 else { return }
    // Only meter near the rollover. Prefer a brief pause to splitting a word.
    var rms: Float = 0
    vDSP_rmsqv(channel, 1, &rms, vDSP_Length(buffer.frameLength))
    silence = rms < 0.012 ? silence + Double(buffer.frameLength) / buffer.format.sampleRate : 0
    if silence >= 0.16 {
      self.pauseHandler = nil
      DispatchQueue.main.async(execute: pauseHandler)
    }
  }

  func switchTo(_ next: SFSpeechAudioBufferRecognitionRequest?) {
    lock.lock()
    let previous = destination
    destination = next
    silence = 0
    pauseHandler = nil
    lock.unlock()
    previous?.endAudio()
  }
}

/// Session state and all Speech callbacks are serialized on the main queue.
/// The React Native bridge receives only text and status, never raw audio.
final class DictationSession {
  let id: String
  private let emit: (String, String, String) -> Void
  private let audio = AVAudioSession.sharedInstance()
  private let feed = AudioFeed()
  private var engine: AVAudioEngine?
  private var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var recognizer: SFSpeechRecognizer?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var queued: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var deadline: DispatchWorkItem?
  private var idle: DispatchWorkItem?
  private var observers: [NSObjectProtocol] = []
  private(set) var requiresLocal = true
  private var latest = ""
  private var stopping = false
  private var closed = false

  init(id: String, emit: @escaping (String, String, String) -> Void) {
    self.id = id
    self.emit = emit
  }

  func prepare(_ locale: String, allowOnline: Bool) {
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
      return fail("unsupported")
    }
    requiresLocal = !allowOnline || recognizer.supportsOnDeviceRecognition
    guard !requiresLocal || recognizer.supportsOnDeviceRecognition else { return fail("unsupported") }
    self.recognizer = recognizer
    recognizer.queue = .main
    SFSpeechRecognizer.requestAuthorization { [weak self] status in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        guard status == .authorized else { return self.fail("speechDenied") }
        self.requestMicrophone()
      }
    }
  }

  private func requestMicrophone() {
    let callback: (Bool) -> Void = { [weak self] allowed in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        guard allowed else { return self.fail("micDenied") }
        // Acquiring permission never starts the engine. Only a new press can.
        self.emit("ready", "", "")
      }
    }
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: callback)
    } else {
      audio.requestRecordPermission(callback)
    }
  }

  private func observe(_ name: Notification.Name, perform: @escaping (DictationSession) -> Void) {
    observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) {
      [weak self] _ in
      guard let self, !self.closed else { return }
      perform(self)
    })
  }

  private func newRequest() -> SFSpeechAudioBufferRecognitionRequest {
    let next = SFSpeechAudioBufferRecognitionRequest()
    next.requiresOnDeviceRecognition = requiresLocal
    next.shouldReportPartialResults = true
    next.taskHint = .dictation
    if #available(iOS 16.0, *) { next.addsPunctuation = true }
    return next
  }

  func beginCapture(allowOnline: Bool) {
    guard !closed, !stopping, engine == nil else { return }
    guard UIApplication.shared.applicationState == .active else { return interrupt() }
    guard let recognizer, recognizer.isAvailable else { return fail("unavailable") }
    // Recheck immediately before opening the microphone. Never downgrade a
    // local session to server recognition partway through a long utterance.
    requiresLocal = requiresLocal || !allowOnline || recognizer.supportsOnDeviceRecognition
    guard !requiresLocal || recognizer.supportsOnDeviceRecognition else { return fail("unsupported") }
    do {
      previousAudio = (audio.category, audio.mode, audio.categoryOptions)
      try audio.setCategory(.record, mode: .measurement)
      try audio.setActive(true)
      let engine = AVAudioEngine()
      let input = engine.inputNode
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else { return fail("noInput") }
      let first = newRequest()
      feed.switchTo(first)
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { [feed] buffer, _ in
        feed.append(buffer)
      }
      self.engine = engine
      engine.prepare()
      try engine.start()
      observe(UIApplication.willResignActiveNotification) { $0.interrupt() }
      observe(AVAudioSession.interruptionNotification) { $0.interrupt() }
      observe(AVAudioSession.mediaServicesWereResetNotification) { $0.interrupt() }
      observe(.AVAudioEngineConfigurationChange) { session in
        if session.engine?.isRunning == false { session.interrupt() }
      }
      emit("started", "", "")
      resetIdleTimeout()
      recognize(first)
    } catch {
      fail("noInput")
    }
  }

  private func recognize(_ current: SFSpeechAudioBufferRecognitionRequest) {
    guard let recognizer, !requiresLocal || recognizer.supportsOnDeviceRecognition else {
      return fail("unsupported")
    }
    guard recognizer.isAvailable else { return fail("unavailable") }
    request = current
    latest = ""
    task = recognizer.recognitionTask(with: current) { [weak self, weak current] result, error in
      guard let self, !self.closed, let current, self.request === current else { return }
      if let result {
        let text = result.bestTranscription.formattedString
        if !text.isEmpty && text != self.latest {
          self.latest = text
          self.emit("partial", text, "")
          if !self.stopping { self.resetIdleTimeout() }
        }
        if result.isFinal { return self.completeSegment() }
      }
      if error != nil { self.fail(self.latest.isEmpty ? "noSpeech" : "interrupted") }
    }
    // Rotate before the single-task duration limit. While the previous result
    // finalizes, the same uninterrupted tap fills the next local request.
    if stopping {
      waitForFinal()
    } else {
      schedule(after: 42) { [weak current] session in
        session.feed.onPause { [weak session, weak current] in
          guard let session, let current, session.request === current else { return }
          session.rotate()
        }
        session.schedule(after: 10) { $0.rotate() }
      }
    }
  }

  private func rotate() {
    guard !closed, !stopping, queued == nil else { return }
    let next = newRequest()
    queued = next
    feed.switchTo(next)
    waitForFinal()
  }

  private func completeSegment() {
    deadline?.cancel()
    task = nil
    request = nil
    if let next = queued {
      queued = nil
      emit("segment", latest, "")
      recognize(next)
    } else if stopping {
      cancel()
      emit("final", latest, "")
    } else if !latest.isEmpty {
      let next = newRequest()
      feed.switchTo(next)
      emit("segment", latest, "")
      recognize(next)
    } else {
      fail("noSpeech")
    }
  }

  private func resetIdleTimeout() {
    idle?.cancel()
    let timer = DispatchWorkItem { [weak self] in self?.fail("noSpeech") }
    idle = timer
    DispatchQueue.main.asyncAfter(deadline: .now() + 18, execute: timer)
  }

  private func schedule(after seconds: Double, _ action: @escaping (DictationSession) -> Void) {
    deadline?.cancel()
    let timer = DispatchWorkItem { [weak self] in
      guard let self, !self.closed else { return }
      action(self)
    }
    deadline = timer
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: timer)
  }

  private func waitForFinal() {
    schedule(after: 3) { $0.fail("timeout") }
  }

  func finish() {
    guard !closed, !stopping else { return }
    guard engine != nil else { return fail("noSpeech") }
    stopping = true
    idle?.cancel()
    releaseMicrophone()
    waitForFinal()
  }

  private func releaseMicrophone() {
    if let engine {
      self.engine = nil
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
    }
    feed.switchTo(nil)
    if let (category, mode, options) = previousAudio {
      previousAudio = nil
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
      try? audio.setCategory(category, mode: mode, options: options)
    }
  }

  func interrupt() { fail("interrupted") }

  private func fail(_ reason: String) {
    guard !closed else { return }
    cancel()
    emit("error", latest, reason)
  }

  func cancel() {
    guard !closed else { return }
    closed = true
    idle?.cancel()
    deadline?.cancel()
    observers.forEach(NotificationCenter.default.removeObserver)
    observers.removeAll()
    releaseMicrophone()
    task?.cancel()
    task = nil
    request = nil
    queued = nil
    recognizer = nil
  }
}
