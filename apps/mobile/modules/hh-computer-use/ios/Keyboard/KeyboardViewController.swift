import UIKit
import notify

final class KeyboardViewController: UIInputViewController {
  private let label = UILabel()
  private let globe = UIButton(type: .system)
  private var observation: CaptureObservation?
  private var timer: Timer?
  private var input: KeyboardInput?
  private var activation = UUID()
  private var document: UUID?
  private var lastBeat = Date.distantPast
  private var secure = false
  private let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true

  override func viewDidLoad() {
    super.viewDidLoad()
    label.font = .preferredFont(forTextStyle: .subheadline)
    label.adjustsFontSizeToFitWidth = true
    label.minimumScaleFactor = 0.75
    globe.setImage(UIImage(systemName: "globe"), for: .normal)
    globe.accessibilityLabel = chinese ? "切换键盘" : "Next keyboard"
    globe.addTarget(self, action: #selector(handleInputModeList(from:with:)), for: .allTouchEvents)
    let row = UIStackView(arrangedSubviews: [globe, label])
    row.spacing = 8
    row.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(row)
    let height = view.heightAnchor.constraint(equalToConstant: 52)
    height.priority = .defaultHigh
    let keyWidth = globe.widthAnchor.constraint(equalToConstant: 44)
    keyWidth.priority = .defaultHigh
    NSLayoutConstraint.activate([
      height,
      row.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 8),
      row.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
      row.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      row.heightAnchor.constraint(equalToConstant: 44),
      keyWidth
    ])
  }

  override func viewWillLayoutSubviews() {
    super.viewWillLayoutSubviews()
    // On Face ID devices iOS supplies the switch key below the input view.
    globe.isHidden = !needsInputModeSwitchKey
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard timer == nil else { return }
    observation = try? CaptureObservation(KeyboardInput.pending) { [weak self] in self?.service() }
    timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      self?.service()
    }
    service()
  }

  override func viewWillDisappear(_ animated: Bool) {
    timer?.invalidate()
    timer = nil
    observation = nil
    try? input?.publish(.init(activation: activation, date: Date(), active: false, secure: false))
    input = nil
    lastBeat = .distantPast
    document = nil
    super.viewWillDisappear(animated)
  }

  private func service() {
    guard timer != nil, let window = view.window, !window.isHidden, !view.bounds.isEmpty else { return }
    guard hasFullAccess else {
      label.text = chinese ? "请开启「允许完全访问」" : "Turn on Allow Full Access"
      if input != nil || -lastBeat.timeIntervalSinceNow >= 1 {
        notify_post(KeyboardInput.denied)
        lastBeat = Date()
      }
      input = nil
      document = nil
      return
    }
    do {
      if input == nil { input = KeyboardInput(store: try CaptureStore.shared()) }
      guard let input else { return }
      let proxy = textDocumentProxy
      let isSecure = proxy.isSecureTextEntry == true
      if document != proxy.documentIdentifier || secure != isSecure {
        document = proxy.documentIdentifier
        secure = isSecure
        activation = UUID()
        lastBeat = .distantPast
      }
      if -lastBeat.timeIntervalSinceNow >= 1 {
        try input.publish(.init(activation: activation, date: Date(), active: true, secure: secure))
        lastBeat = Date()
      }
      label.text = secure
        ? (chinese ? "安全输入框不可用" : "Unavailable in secure fields")
        : (chinese ? "hi harness 输入法已就绪" : "hi harness keyboard ready")
      try input.receive(activation: activation, secure: secure) { action, text in
        action.apply(text, to: proxy)
      }
    } catch {
      label.text = chinese ? "hi harness 输入法不可用" : "hi harness keyboard unavailable"
    }
  }
}
