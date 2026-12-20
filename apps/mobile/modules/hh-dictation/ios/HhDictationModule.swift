import ExpoModulesCore

public final class HhDictationModule: Module {
  private var active: DictationSession?

  public func definition() -> ModuleDefinition {
    Name("HhDictation")
    Events("onDictation")

    AsyncFunction("start") { [weak self] (id: String, locale: String) in
      guard let self else { return }
      self.active?.cancel()
      let session = DictationSession(id: id) { [weak self] kind, text, reason in
        guard let self, self.active?.id == id else { return }
        if kind == "error" || kind == "final" { self.active = nil }
        self.sendEvent("onDictation", ["id": id, "kind": kind, "text": text, "reason": reason])
      }
      self.active = session
      session.start(locale)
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
      DispatchQueue.main.async { self?.active?.interrupt() }
    }
    OnDestroy { [weak self] in
      let session = self?.active
      DispatchQueue.main.async { session?.cancel() }
    }
  }
}
