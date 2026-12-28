import ExpoModulesCore
import Foundation

public final class HhDictationModule: Module {
  private var active: DictationSession?
  private var playback: SpeechPlayback?
  private let preferenceKey = "hh.dictation.allowAppleOnline"

  private var allowOnline: Bool {
    UserDefaults.standard.object(forKey: preferenceKey) as? Bool ?? false
  }

  private func newSession(_ id: String) -> DictationSession {
    active?.cancel()
    let session = DictationSession(id: id, onLevel: { [weak self] level in
      guard let self, self.active?.id == id else { return }
      self.sendEvent("onDictation", ["id": id, "kind": "level", "level": level])
    }) { [weak self] kind, text, reason in
      guard let self, self.active?.id == id else { return }
      if kind == "error" || kind == "final" || kind == "recorded" { self.active = nil }
      if kind == "audio" {
        self.sendEvent("onDictation", ["id": id, "kind": kind, "audio": text])
      } else {
        self.sendEvent("onDictation", ["id": id, "kind": kind, "text": text, "reason": reason])
      }
    }
    active = session
    return session
  }

  private func output(_ id: String, _ promise: Promise) -> SpeechPlayback? {
    guard active?.isRecording != true else {
      promise.resolve(false)
      return nil
    }
    playback?.stop()
    let next = SpeechPlayback(id: id) { [weak self] success in
      if self?.playback?.id == id { self?.playback = nil }
      promise.resolve(success)
    }
    playback = next
    return next
  }

  public func definition() -> ModuleDefinition {
    Name("HhDictation")
    Events("onDictation")

    Function("allowsOnlineRecognition") { self.allowOnline }
    Function("setOnlineRecognition") { (enabled: Bool) in
      UserDefaults.standard.set(enabled, forKey: self.preferenceKey)
    }

    AsyncFunction("prepare") { [weak self] (id: String, locale: String) in
      guard let self else { return }
      self.newSession(id).prepare(locale, allowOnline: self.allowOnline)
    }.runOnQueue(.main)

    AsyncFunction("prepareRecording") { [weak self] (id: String, rate: Int) in
      self?.newSession(id).prepareRecording(rate)
    }.runOnQueue(.main)

    Function("speechId") { UUID().uuidString }
    AsyncFunction("speak") { (id: String, text: String, locale: String, promise: Promise) in
      self.output(id, promise)?.speak(text, locale: locale)
    }.runOnQueue(.main)
    AsyncFunction("play") { (id: String, audio: String, promise: Promise) in
      self.output(id, promise)?.play(audio)
    }.runOnQueue(.main)
    AsyncFunction("stopPlayback") { (id: String) in
      if self.playback?.id == id { self.playback?.stop() }
    }.runOnQueue(.main)

    AsyncFunction("start") { [weak self] (id: String) in
      guard let self, self.active?.id == id else { return }
      self.playback?.stop()
      self.active?.beginCapture(allowOnline: self.allowOnline)
    }.runOnQueue(.main)

    AsyncFunction("enteredCancelTarget") { [weak self] (id: String) in
      guard let self, self.active?.id == id else { return }
      self.active?.enteredCancelTarget()
    }.runOnQueue(.main)

    AsyncFunction("finish") { [weak self] (id: String) in
      guard let self else { return }
      if self.active?.id == id { self.active?.finish() }
    }.runOnQueue(.main)

    AsyncFunction("cancel") { [weak self] (id: String) in
      guard let self else { return }
      if self.active?.id == id {
        self.active?.cancel()
        self.active = nil
      }
    }.runOnQueue(.main)

    OnAppEntersBackground { [weak self] in
      DispatchQueue.main.async {
        self?.active?.interrupt()
        self?.playback?.stop()
      }
    }
    OnDestroy { [weak self] in
      let session = self?.active
      let audio = self?.playback
      DispatchQueue.main.async {
        session?.cancel()
        audio?.stop()
      }
    }
  }
}
