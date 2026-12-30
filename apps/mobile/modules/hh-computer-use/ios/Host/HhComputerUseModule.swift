import ExpoModulesCore
import ReplayKit
import UIKit

// This view is only mounted after the user accepts the disclosure. Keep the real system button.
final class BroadcastPicker: ExpoView {
  private let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 52, height: 52))

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    picker.preferredExtension = Bundle.main.bundleIdentifier.map { $0 + ".HhBroadcast" }
    picker.showsMicrophoneButton = false
    addSubview(picker)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    picker.frame = bounds
  }
}

public final class HhComputerUseModule: Module {
  private var observations: [CaptureObservation] = []
  private var lifecycle: [NSObjectProtocol] = []
  private var waiting: (request: FrameRequest, promise: Promise)?
  private var timeout: DispatchWorkItem?
  private var lastRevision: UUID?
  private var lastPreviewID: UUID?
  private var preview = PreviewController()
  private var holdingIdleTimer = false
  private var lastPhase = SharingPhase.stopped
  private let hardware = SharingControl.hardware
  // Expo's synchronous state getter can run on the JS thread. CoreBluetooth stays on main.
  private let snapshotLock = NSLock()
  private var hardwareSnapshot = HidStatus()
  private var activityError: String?
  private var stopStream: (() -> Void)?
  private var keyboard: KeyboardHost?

  public func definition() -> ModuleDefinition {
    Name("HhComputerUse")
    Events("onSharingChange")
    View(BroadcastPicker.self) {}

    Function("sharingState") { () -> [String: Any] in
      guard let state = try? CaptureStore.shared().read() else {
        return ["enabled": false, "status": "stopped", "revision": "", "unavailable": true]
      }
      self.snapshotLock.lock()
      defer { self.snapshotLock.unlock() }
      var result: [String: Any] = [
        "enabled": state.enabled, "status": state.phase.rawValue,
        "keepAwake": state.keepAwake ?? true,
        "revision": state.revision.uuidString, "pending": state.armedUntil != nil,
        "showPicker": state.armedUntil != nil && !Self.modern,
        "hardware": self.hardwareSnapshot.payload
      ]
      if let settings = state.preview {
        result["preview"] = [
          "id": settings.id.uuidString, "priority": settings.priority.rawValue,
          "resolution": settings.resolution, "quality": settings.quality.rawValue,
          "colorMode": settings.colorMode.rawValue,
          "intervalMs": settings.intervalMs, "adaptive": settings.adaptive
        ] as [String: Any]
      }
      result["activityError"] = self.activityError
      result["hardwareErrorDetail"] = self.hardwareSnapshot.errorDetail
      return result
    }

    Function("setBeta") { [weak self] (enabled: Bool) throws in
      try CaptureStore.shared().update { $0 = CaptureSession(enabled: enabled) }
      // The last JS listener can disappear immediately on logout, before Darwin delivers the update.
      DispatchQueue.main.async { self?.refresh() }
    }

    OnStartObserving { [weak self] in
      DispatchQueue.main.async { self?.observe() }
    }
    OnStopObserving { [weak self] in
      DispatchQueue.main.async { self?.cleanUp() }
    }
    OnDestroy { [weak self] in
      guard let self else { return }
      DispatchQueue.main.async { self.cleanUp() }
    }

    AsyncFunction("startSharing") { () throws in
      try self.start()
    }.runOnQueue(.main)

    AsyncFunction("sharingControl") { (action: String) async throws in
      _ = try await SharingControl.perform(action)
    }

    AsyncFunction("setKeepAwake") { (enabled: Bool) throws in
      try CaptureStore.shared().update {
        guard $0.enabled else { throw CaptureError.denied }
        $0.keepAwake = enabled
      }
      self.refresh(force: true)
    }.runOnQueue(.main)

    AsyncFunction("scanHardware") { () throws in
      guard try CaptureStore.shared().read().enabled else { throw CaptureError.denied }
      self.hardware.scan()
    }.runOnQueue(.main)

    AsyncFunction("selectHardware") { (identifier: String?) throws in
      let session = try CaptureStore.shared().read()
      guard session.enabled, session.phase == .stopped, session.armedUntil == nil else {
        throw CaptureError.denied
      }
      try self.hardware.select(identifier)
    }.runOnQueue(.main)

    AsyncFunction("hardwareCommand") { (revision: String, fields: [String: Any], promise: Promise) in
      self.dispatch(revision, fields, promise)
    }.runOnQueue(.main)

    AsyncFunction("controlSharingIfCurrent") { (action: String, revision: String) async throws -> String in
      try await SharingControl.perform(action, expectedRevision: revision)
    }

    AsyncFunction("captureFrame") { (revision: String, quality: Double, shortEdge: Int,
                                     grayscale: Bool, promise: Promise) in
      if self.waiting?.request.preview != nil { self.finish() }
      self.requestFrame(revision, quality: quality, shortEdge: shortEdge, grayscale: grayscale, promise: promise)
    }.runOnQueue(.main)

    Function("cancelFrame") { [weak self] in
      DispatchQueue.main.async {
        if self?.waiting?.request.preview == nil { self?.finish() }
      }
    }

    AsyncFunction("setPreview") { (enabled: Bool, priority: String, resolution: Int,
                                  quality: String, intervalMs: Int, adaptive: Bool, colorMode: String) throws in
      guard let mode = PreviewSettings.Priority(rawValue: priority),
            let color = PreviewSettings.ColorMode(rawValue: colorMode),
            let tier = PreviewQuality(rawValue: quality) else { throw CaptureError.denied }
      let settings = PreviewSettings(priority: mode, resolution: resolution, quality: tier,
                                     intervalMs: intervalMs, adaptive: adaptive, colorMode: color)
      guard settings.valid else { throw CaptureError.denied }
      try CaptureStore.shared().update {
        guard $0.enabled else { throw CaptureError.denied }
        if $0.request?.preview != nil { $0.request = nil }
        $0.preview = enabled ? settings : nil
      }
      self.refresh()
    }.runOnQueue(.main)

    AsyncFunction("capturePreview") { (revision: String, previewID: String, promise: Promise) in
      self.capturePreview(revision, previewID, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("captureVideoPreview") { (revision: String, previewID: String, codec: String,
                                            force: Bool, promise: Promise) in
      self.capturePreview(revision, previewID, codec: codec, force: force, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("previewFeedback") { (seq: Int, rtt: Int, accepted: Bool, unchanged: Bool) -> Int in
      self.preview.finish(seq, rtt: rtt, accepted: accepted, unchanged: unchanged)
      return self.preview.retryAfterMs(now: Self.uptimeMs)
    }.runOnQueue(.main)

    Function("cancelPreview") { [weak self] in
      DispatchQueue.main.async {
        if self?.waiting?.request.preview != nil { self?.finish() }
        self?.preview.cancel()
      }
    }

    AsyncFunction("keyboardInputStatus") { () -> [String: Any] in
      self.keyboard?.status() ?? ["active": false, "status": "unavailable"]
    }.runOnQueue(.main)

    AsyncFunction("injectText") { (text: String, options: [String: String], promise: Promise) in
      guard let action = KeyboardAction(rawValue: options["action"] ?? "insert"),
            let revision = options["revision"].flatMap(UUID.init(uuidString:)),
            action == .insert ? (1...1000).contains(text.utf16.count) : text.isEmpty else {
        return promise.reject("invalid_action", "Invalid keyboard command")
      }
      guard let keyboard = self.keyboard, UIApplication.shared.isProtectedDataAvailable,
            !self.hardware.status.estop else {
        return promise.resolve(["status": "cancelled"])
      }
      keyboard.inject(text, action: action, revision: revision) { id, result in
        promise.resolve(["id": id.uuidString, "status": result.rawValue])
      }
    }.runOnQueue(.main)

    Function("cancelKeyboardInput") { [weak self] in
      DispatchQueue.main.async { self?.keyboard?.cancel() }
    }
  }

  private static var uptimeMs: Int { Int(DispatchTime.now().uptimeNanoseconds / 1_000_000) }

  private func dispatch(_ revision: String, _ fields: [String: Any], _ promise: Promise) {
    let done: HidCompletion = { [weak self] error in
      var result: [String: Any] = ["ok": error == nil]
      result["error"] = error
      result["hardware"] = self?.hardware.status.payload
      promise.resolve(result)
    }
    guard let command = HidCommand(fields) else { return done("invalid_action") }
    if command.kind == .estop { return hardware.emergencyStop(completion: done) }
    // All input reports, including Consumer Control, require the active sharing grant.
    // Only a status read can run while sharing is stopped.
    let statusOnly = command.kind == .status
    let allowed = {
      guard let session = try? CaptureStore.shared().read(), session.enabled else { return false }
      if statusOnly { return true }
      return session.phase == .running && session.revision.uuidString == revision
        && UIApplication.shared.isProtectedDataAvailable
    }
    guard allowed() else { return done("cancelled") }
    hardware.send(command, allowed: allowed, completion: done)
  }

  private static var modern: Bool {
    #if canImport(ScreenCaptureKit) && compiler(>=6.4)
    if #available(iOS 27.0, *) { return true }
    #endif
    return false
  }

  private func observe() {
    guard observations.isEmpty else { return }
    do {
      observations = [
        try CaptureObservation(CaptureStore.changed) { [weak self] in self?.refresh() },
        try CaptureObservation(CaptureStore.ready) { [weak self] in self?.receive() }
      ]
      keyboard = KeyboardHost(store: try CaptureStore.shared())
    } catch {
      sendEvent("onSharingChange", ["failed": true])
      return
    }
    hardware.onChange = { [weak self] in self?.hardwareChanged() }
    hardwareChanged()
    let notifications = NotificationCenter.default
    lifecycle = [
      notifications.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil,
                                queue: .main) { [weak self] _ in self?.refresh(force: true) },
      notifications.addObserver(forName: UIApplication.willResignActiveNotification, object: nil,
                                queue: .main) { [weak self] _ in self?.setIdleTimerDisabled(false) },
      notifications.addObserver(forName: UIApplication.willTerminateNotification, object: nil,
                                queue: .main) { [weak self] _ in self?.setIdleTimerDisabled(false) },
      notifications.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
                                object: nil, queue: .main) { [weak self] _ in
        self?.hardware.emergencyStop()
        _ = try? CaptureStore.shared().update {
          guard $0.phase == .running else { throw CaptureError.denied }
          try $0.change(to: .paused)
        }
      }
    ]
    refresh()
  }

  private func cleanUp() {
    setIdleTimerDisabled(false)
    if lastPhase == .running { hardware.emergencyStop() }
    hardware.setEnabled(false)
    hardware.onChange = nil
    lastRevision = nil
    lastPhase = .stopped
    keyboard?.cancel()
    keyboard = nil
    observations.removeAll()
    lifecycle.forEach(NotificationCenter.default.removeObserver)
    lifecycle.removeAll()
    finish()
    stopStream?()
    stopStream = nil
  }

  // All lifecycle and Darwin callbacks, including teardown, run on the main queue.
  private func setIdleTimerDisabled(_ disabled: Bool) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard holdingIdleTimer != disabled else { return }
    holdingIdleTimer = disabled
    UIApplication.shared.isIdleTimerDisabled = disabled
  }

  private func refresh(force: Bool = false) {
    guard let state = try? CaptureStore.shared().read() else {
      setIdleTimerDisabled(false)
      hardware.emergencyStop()
      keyboard?.cancel()
      finish()
      sendEvent("onSharingChange", ["failed": true])
      return
    }
    keyboard?.cancel(unless: state.revision)
    setIdleTimerDisabled(!observations.isEmpty && state.shouldPreventSleep &&
                         UIApplication.shared.applicationState == .active)
    if let waiting, state.request != waiting.request {
      // A producer rejection (including the encoder budget) invalidates the baseline.
      if let ticket = waiting.request.preview, ticket.settings.id == state.preview?.id,
         state.revision == lastRevision {
        preview.finish(ticket.frameSeq, rtt: 0, accepted: false)
      }
      finish()
    }
    let newSession = lastRevision != state.revision
    if newSession || lastPreviewID != state.preview?.id {
      lastPreviewID = state.preview?.id
      if let settings = state.preview { preview.configure(settings) }
      else { preview.cancel() }
    } else if !force { return }
    lastRevision = state.revision
    // Also cover system/extension stops and sign-out that bypass SharingControl.
    if lastPhase == .running, state.phase != .running || (newSession && hardware.status.busy),
       !hardware.status.estop {
      hardware.emergencyStop()
    }
    lastPhase = state.phase
    hardware.setEnabled(state.enabled)
    if state.phase == .stopped && state.armedUntil == nil {
      stopStream?()
      stopStream = nil
      setActivityError(nil)
    }
    if force, UIApplication.shared.applicationState == .active { startActivity(state) }
    sendEvent("onSharingChange", [:])
    syncActivity(state)
  }

  private func setActivityError(_ value: String?) {
    snapshotLock.lock()
    activityError = value
    snapshotLock.unlock()
  }

  private func hardwareChanged() {
    let status = hardware.status
    if status.estop { keyboard?.cancel() }
    snapshotLock.lock()
    let changed = hardwareSnapshot.connected != status.connected || hardwareSnapshot.estop != status.estop
    hardwareSnapshot = status
    snapshotLock.unlock()
    sendEvent("onSharingChange", [:])
    if changed, let session = try? CaptureStore.shared().read() { syncActivity(session) }
  }

  private func startActivity(_ state: CaptureSession) {
    if #available(iOS 17.0, *) {
      do {
        try SharingAttributes.start(state, connected: hardware.status.connected, estop: hardware.status.estop)
        setActivityError(nil)
      } catch {
        setActivityError(SharingAttributes.diagnostic(error))
        sendEvent("onSharingChange", [:])
      }
    }
  }

  private func syncActivity(_ state: CaptureSession) {
    if #available(iOS 17.0, *) {
      Task { @MainActor [weak self] in
        guard let self, self.lastRevision == state.revision,
              (try? CaptureStore.shared().read().revision) == state.revision else { return }
        await SharingAttributes.sync(state, connected: self.hardware.status.connected,
                                     estop: self.hardware.status.estop)
      }
    }
  }

  private func start() throws {
    guard !observations.isEmpty, UIApplication.shared.applicationState == .active,
          UIApplication.shared.isProtectedDataAvailable else { throw CaptureError.denied }
    let store = try CaptureStore.shared()
    let size = UIScreen.main.bounds.size
    let session = try store.update {
      guard $0.enabled, $0.phase == .stopped, $0.armedUntil == nil else { throw CaptureError.denied }
      $0 = CaptureSession(enabled: true, armedUntil: Date().addingTimeInterval(60),
                          pointWidth: Int(size.width), pointHeight: Int(size.height),
                          keepAwake: $0.keepAwake, preview: $0.preview,
                          watchGeometry: hardware.status.selectedId != nil)
    }
    startActivity(session)
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
      _ = try? store.update {
        guard $0.id == session.id, $0.armedUntil != nil else { throw CaptureError.denied }
        try $0.change(to: .stopped)
      }
    }
    #if canImport(ScreenCaptureKit) && compiler(>=6.4)
    if #available(iOS 27.0, *) {
      let capture = ScreenStream(store: store, session: session)
      do {
        try capture.present()
        stopStream = { capture.stop() }
      } catch {
        capture.stop()
        throw error
      }
    }
    #endif
  }

  private func capturePreview(_ revision: String, _ previewID: String, codec: String? = nil,
                              force: Bool = false, promise: Promise) {
    guard self.lastRevision?.uuidString == revision, self.lastPreviewID?.uuidString == previewID,
          self.waiting == nil else { return promise.reject("unavailable", "Preview unavailable") }
    let now = Self.uptimeMs
    guard var ticket = self.preview.take(now: now) else {
      return promise.resolve(["retryAfterMs": max(50, self.preview.retryAfterMs(now: now))])
    }
    ticket.codec = codec
    ticket.forceKeyFrame = force
    self.requestFrame(revision, quality: ticket.settings.compression, preview: ticket, promise: promise)
  }

  private func requestFrame(_ revision: String, quality: Double, shortEdge: Int? = nil,
                            grayscale: Bool? = nil, preview ticket: PreviewTicket? = nil,
                            promise: Promise) {
    guard waiting == nil, (0.1...1).contains(quality), [480, 540, 720].contains(shortEdge ?? 720), UIApplication.shared.isProtectedDataAvailable
    else {
      if ticket != nil { preview.cancel() }
      return promise.reject("unavailable", "Cannot request a frame")
    }
    let request = FrameRequest(id: UUID(), expires: Date().addingTimeInterval(5),
                               quality: quality, shortEdge: shortEdge, grayscale: grayscale, preview: ticket)
    do {
      try CaptureStore.shared().update {
        guard $0.enabled, $0.phase == .running, $0.revision.uuidString == revision,
              $0.request == nil else { throw CaptureError.denied }
        if let ticket, $0.preview?.id != ticket.settings.id { throw CaptureError.denied }
        $0.request = request
      }
    } catch {
      if ticket != nil { preview.cancel() }
      return promise.reject("unavailable", "Screen sharing unavailable")
    }
    waiting = (request, promise)
    let job = DispatchWorkItem { [weak self] in self?.finish() }
    timeout = job
    DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: job)
  }

  private func receive() {
    guard let waiting else { return }
    guard UIApplication.shared.isProtectedDataAvailable,
          let frame = try? CaptureStore.shared().consume(waiting.request) else { return }
    finish(frame)
  }

  private func finish(_ frame: CapturedFrame? = nil) {
    guard let waiting else { return }
    self.waiting = nil
    timeout?.cancel()
    timeout = nil
    let cleared = try? CaptureStore.shared().update {
      guard $0.request == waiting.request else { throw CaptureError.denied }
      $0.request = nil
    }
    guard let frame, cleared?.phase == .running else {
      if waiting.request.preview != nil { preview.cancel() }
      return waiting.promise.reject("unavailable", "Frame cancelled or unavailable")
    }
    var result: [String: Any] = [
      "width": frame.width, "height": frame.height, "orientation": frame.orientation,
      "pointWidth": frame.pointWidth, "pointHeight": frame.pointHeight
    ]
    if let ticket = waiting.request.preview {
      let unchanged = frame.jpeg.isEmpty && frame.video == nil
      result.merge(ticket.metadata(capturedAt: frame.capturedAt, unchanged: unchanged)) { _, value in value }
    }
    if let video = frame.video {
      result["video"] = ["codec": video.codec, "keyFrame": video.keyFrame, "ptsUs": video.ptsUs] as [String: Any]
      result["data"] = video.data
    } else if !frame.jpeg.isEmpty {
      result["data"] = frame.jpeg
    }
    waiting.promise.resolve(result)
  }
}
