import AVFoundation

/// Own the playback category only while an utterance or audio clip is active.
final class SpeechPlayback: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
  let id: String
  private let audio = AVAudioSession.sharedInstance()
  private var player: AVAudioPlayer?
  private var synthesizer: AVSpeechSynthesizer?
  private var previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var completion: ((Bool) -> Void)?

  init(id: String, completion: @escaping (Bool) -> Void) {
    self.id = id
    self.completion = completion
  }

  private func activate() throws {
    previous = (audio.category, audio.mode, audio.categoryOptions)
    try audio.setCategory(.playback, mode: .spokenAudio)
    try audio.setActive(true)
    for event in [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereResetNotification,
                  AVAudioSession.routeChangeNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(interrupt(_:)), name: event, object: audio)
    }
  }

  @objc private func interrupt(_ notification: Notification) {
    if notification.name == AVAudioSession.routeChangeNotification,
       notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt !=
        AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { return }
    DispatchQueue.main.async { [weak self] in self?.stop() }
  }

  func speak(_ text: String, locale: String) {
    guard let voice = AVSpeechSynthesisVoice(language: locale) else { return stop() }
    do {
      try activate()
      let speech = AVSpeechSynthesizer()
      synthesizer = speech
      speech.delegate = self
      let utterance = AVSpeechUtterance(string: text)
      utterance.voice = voice
      speech.speak(utterance)
    } catch { stop() }
  }

  func play(_ base64: String) {
    guard let data = Data(base64Encoded: base64) else { return stop() }
    do {
      let clip = try AVAudioPlayer(data: data)
      try activate()
      player = clip
      clip.delegate = self
      if !clip.play() { stop() }
    } catch { stop() }
  }

  func stop(success: Bool = false) {
    guard let completion else { return }
    self.completion = nil
    NotificationCenter.default.removeObserver(self)
    player?.delegate = nil
    player?.stop()
    synthesizer?.delegate = nil
    synthesizer?.stopSpeaking(at: .immediate)
    player = nil
    synthesizer = nil
    if let (category, mode, options) = previous {
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
      try? audio.setCategory(category, mode: mode, options: options)
      previous = nil
    }
    completion(success)
  }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    stop(success: flag)
  }

  func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) { stop() }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    stop(success: true)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    stop()
  }
}
