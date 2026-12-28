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
  private var pcm: SpeechPCM?
  private var silence: TimeInterval = 0
  private var meter: DictationMeter?
  private var levelTimer: Timer?
  private let onLevel: (Float) -> Void

  init(onLevel: @escaping (Float) -> Void) {
    self.onLevel = onLevel
  }

  // Pace bridge events independently of the tap. Never wait for the audio
  // thread on the main queue, or replay a burst of callbacks after a stall.
  func startMetering(sampleRate: Double, pcm: SpeechPCM?) {
    self.pcm = pcm
    meter = DictationMeter(sampleRate: sampleRate)
    let timer = Timer(timeInterval: DictationMeter.interval, repeats: true) { [weak self] _ in
      guard let self, self.lock.try() else { return }
      let level = self.meter?.nextLevel()
      self.lock.unlock()
      if let level { self.onLevel(level) }
    }
    levelTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  func onPause(_ handler: @escaping () -> Void) {
    lock.lock()
    pauseHandler = handler
    lock.unlock()
  }

  func append(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    defer { lock.unlock() }
    guard destination != nil || pcm != nil else { return }
    destination?.append(buffer)
    pcm?.append(buffer)
    guard let channel = buffer.floatChannelData?[0],
          buffer.frameLength > 0 else { return }
    meter?.append(channel, count: Int(buffer.frameLength), stride: buffer.stride)
    // Prefer a brief pause to splitting a word near the rollover.
    guard let pauseHandler else { return }
    let duration = Double(buffer.frameLength) / buffer.format.sampleRate
    var rms: Float = 0
    vDSP_rmsqv(channel, vDSP_Stride(buffer.stride), &rms, vDSP_Length(buffer.frameLength))
    silence = rms < 0.012 ? silence + duration : 0
    if silence >= 0.16 {
      self.pauseHandler = nil
      DispatchQueue.main.async(execute: pauseHandler)
    }
  }

  func switchTo(_ next: SFSpeechAudioBufferRecognitionRequest?) {
    if next == nil {
      levelTimer?.invalidate()
      levelTimer = nil
    }
    lock.lock()
    let previous = destination
    destination = next
    if next == nil { pcm = nil }
    silence = 0
    pauseHandler = nil
    lock.unlock()
    previous?.endAudio()
  }
}

/// Session state and all Speech callbacks are serialized on the main queue.
/// Only an explicitly selected Runtime session sends PCM to the bridge.
final class DictationSession {
  let id: String
  var isRecording: Bool { engine != nil }
  private let emit: (String, String, String) -> Void
  private let audio = AVAudioSession.sharedInstance()
  private let cancelFeedback = UIImpactFeedbackGenerator(style: .light)
  private var restoreHaptics = false
  private let feed: AudioFeed
  private var engine: AVAudioEngine?
  private var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var recognizer: SFSpeechRecognizer?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var queued: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var deadline: DispatchWorkItem?
  private var idle: DispatchWorkItem?
  private var observers: [NSObjectProtocol] = []
  private var recordingRate: Int?
  private var recording: SpeechPCM?
  private var requiresLocal = true
  private var transcript = DictationTranscript()
  private var stopping = false
  private var closed = false

  init(id: String, onLevel: @escaping (Float) -> Void, emit: @escaping (String, String, String) -> Void) {
    self.id = id
    self.feed = AudioFeed(onLevel: onLevel)
    self.emit = emit
  }

  func prepareRecording(_ rate: Int) {
    guard rate == 16000 || rate == 24000 else { return fail("unsupported") }
    recordingRate = rate
    requestMicrophone()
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
    guard UIApplication.shared.applicationState == .active else { return fail("interrupted") }
    if recordingRate == nil {
      guard let recognizer, recognizer.isAvailable else { return fail("unavailable") }
      // Never downgrade a local session to server recognition.
      requiresLocal = requiresLocal || !allowOnline || recognizer.supportsOnDeviceRecognition
      guard !requiresLocal || recognizer.supportsOnDeviceRecognition else { return fail("unsupported") }
    }
    do {
      previousAudio = (audio.category, audio.mode, audio.categoryOptions)
      try audio.setCategory(.record, mode: .measurement)
      // Recording normally suppresses haptics. Feedback is optional and must
      // not prevent capture on devices where the session rejects this option.
      if !audio.allowHapticsAndSystemSoundsDuringRecording {
        try? audio.setAllowHapticsAndSystemSoundsDuringRecording(true)
        restoreHaptics = audio.allowHapticsAndSystemSoundsDuringRecording
      }
      try audio.setActive(true)
      let engine = AVAudioEngine()
      let input = engine.inputNode
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else { return fail("noInput") }
      var first: SFSpeechAudioBufferRecognitionRequest?
      if let rate = recordingRate {
        recording = SpeechPCM(inputRate: format.sampleRate, rate: rate) { [weak self] audio in
          DispatchQueue.main.async {
            guard let self, !self.closed else { return }
            guard let audio else { return self.fail("noInput") }
            self.emit("audio", audio, "")
          }
        }
        guard recording != nil else { return fail("noInput") }
      } else {
        first = newRequest()
        feed.switchTo(first)
      }
      feed.startMetering(sampleRate: format.sampleRate, pcm: recording)
      let tapFrames = AVAudioFrameCount(max(1, format.sampleRate * DictationMeter.interval / 2))
      input.installTap(onBus: 0, bufferSize: tapFrames, format: format) { [feed] buffer, _ in
        feed.append(buffer)
      }
      self.engine = engine
      engine.prepare()
      try engine.start()
      cancelFeedback.prepare()
      observe(UIApplication.willResignActiveNotification) { $0.interrupt() }
      observe(AVAudioSession.interruptionNotification) { $0.interrupt() }
      observe(AVAudioSession.mediaServicesWereResetNotification) { $0.interrupt() }
      observers.append(NotificationCenter.default.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: audio, queue: .main
      ) { [weak self] note in
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return }
        if [.oldDeviceUnavailable, .newDeviceAvailable, .noSuitableRouteForCategory].contains(reason) {
          self?.interrupt()
        }
      })
      observe(.AVAudioEngineConfigurationChange) { session in
        if session.engine?.isRunning == false { session.interrupt() }
      }
      emit("started", "", "")
      if let first {
        resetIdleTimeout()
        recognize(first)
      } else {
        schedule(after: 295) { $0.fail("timeout") }
      }
    } catch {
      fail("noInput")
    }
  }

  private func recognize(_ current: SFSpeechAudioBufferRecognitionRequest) {
    // The preceding task is already committed, even if starting this one fails.
    transcript = DictationTranscript()
    guard let recognizer, !requiresLocal || recognizer.supportsOnDeviceRecognition else {
      return fail("unsupported")
    }
    guard recognizer.isAvailable else { return fail("unavailable") }
    request = current
    task = recognizer.recognitionTask(with: current) { [weak self, weak current] result, error in
      guard let self, !self.closed, let current, self.request === current else { return }
      if let result {
        let best = result.bestTranscription
        let previous = self.transcript.latest
        let sealed = self.transcript.update(
          best.formattedString,
          start: best.segments.first?.timestamp,
          end: best.segments.last.map { $0.timestamp + $0.duration }
        )
        if let sealed { self.emit("segment", sealed, "") }
        if sealed != nil || previous != self.transcript.latest {
          self.emit("partial", self.transcript.latest, "")
          if !self.stopping { self.resetIdleTimeout() }
        }
        if result.isFinal { return self.completeSegment() }
      }
      if error != nil {
        if self.queued != nil { return self.completeSegment() }
        self.fail(self.transcript.latest.isEmpty ? "noSpeech" : "interrupted")
      }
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
    let latest = transcript.latest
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
    schedule(after: 3) { session in
      // The tap is already writing to the next request. A late final must
      // neither drop those buffers nor replace the last usable hypothesis.
      guard session.queued != nil else { return session.fail("timeout") }
      session.request = nil
      session.task?.cancel()
      session.completeSegment()
    }
  }

  func enteredCancelTarget() {
    guard !closed, !stopping, engine != nil else { return }
    cancelFeedback.impactOccurred()
  }

  func finish() {
    guard !closed, !stopping else { return }
    guard engine != nil else { return fail("noSpeech") }
    stopping = true
    idle?.cancel()
    releaseMicrophone()
    if let recording {
      deadline?.cancel()
      recording.finish { [weak self] in
        DispatchQueue.main.async {
          guard let self, !self.closed else { return }
          self.cancel()
          self.emit("recorded", "", "")
        }
      }
    } else {
      waitForFinal()
    }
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
      if restoreHaptics {
        try? audio.setAllowHapticsAndSystemSoundsDuringRecording(false)
        restoreHaptics = false
      }
      try? audio.setCategory(category, mode: mode, options: options)
    }
  }

  func interrupt() {
    // Voice standby holds no microphone. Backgrounding it isn't a failed take.
    if engine != nil { fail("interrupted") }
  }

  private func fail(_ reason: String) {
    guard !closed else { return }
    cancel()
    emit("error", transcript.latest, reason)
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
    recording = nil
  }
}
