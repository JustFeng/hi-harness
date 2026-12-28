import AVFoundation
import Foundation
#if compiler(>=6.2)
import Speech
import Translation
#endif

private let missing = HarnessSetupError(code: "speech_resources_missing")
private let invalid = HarnessSetupError(code: "speech_session_invalid")

@MainActor protocol DeviceTranscription {
    func push(_ pcm: Data) async throws -> String
    func finish() async throws -> String
    func cancel()
}

#if compiler(>=6.2)
@available(macOS 26, *)
@MainActor private final class SystemTranscription: DeviceTranscription {
    private let analyzer: SpeechAnalyzer
    private let input = AsyncStream.makeStream(of: AnalyzerInput.self)
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var results: Task<Void, Error>?
    private var final = "", partial = ""
    private var failed = false
    private let translation: TranslationSession?

    private init(module: any SpeechModule, translation: TranslationSession?) {
        analyzer = SpeechAnalyzer(modules: [module])
        self.translation = translation
    }

    static func start(_ config: [String: Any]) async throws -> SystemTranscription {
        guard let language = config["language"] as? String, ["zh-CN", "en-US"].contains(language),
              let translate = config["translate"] as? Bool else { throw invalid }
        var translation: TranslationSession?
        if translate {
            let source = Locale.Language(identifier: language == "zh-CN" ? "zh-Hans" : "en")
            let target = Locale.Language(identifier: language == "zh-CN" ? "en" : "zh-Hans")
            guard await LanguageAvailability().status(from: source, to: target) == .installed else {
                throw HarnessSetupError(code: "speech_translation_missing")
            }
            translation = TranslationSession(installedSource: source, target: target)
        }
        // Only select an installed locale. Never request a download or use a server recognizer.
        let installed: (Locale) -> Bool = { $0.identifier.replacingOccurrences(of: "_", with: "-") == language }
        let session: SystemTranscription
        switch config["model"] as? String {
        case "dictation":
            guard let locale = await DictationTranscriber.installedLocales.first(where: installed) else { throw missing }
            let module = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
            session = SystemTranscription(module: module, translation: translation)
            session.observe(module.results)
        case "transcription":
            guard SpeechTranscriber.isAvailable,
                  let locale = await SpeechTranscriber.installedLocales.first(where: installed) else { throw missing }
            let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            session = SystemTranscription(module: module, translation: translation)
            session.observe(module.results)
        default: throw invalid
        }
        do {
            try await session.analyzer.prepareToAnalyze(in: session.format)
            try await session.analyzer.start(inputSequence: session.input.stream)
            return session
        } catch {
            session.cancel()
            throw missing
        }
    }

    private func observe<S: AsyncSequence>(_ stream: S) where S.Element: SpeechModuleResult {
        results = Task { [weak self] in
            do {
                for try await result in stream {
                    guard let self, !Task.isCancelled else { return }
                    let text: AttributedString
                    if let value = result as? DictationTranscriber.Result { text = value.text }
                    else if let value = result as? SpeechTranscriber.Result { text = value.text }
                    else { throw invalid }
                    self.partial = String(text.characters)
                    if result.isFinal {
                        self.final += self.partial
                        self.partial = ""
                    }
                }
            } catch { self?.failed = true; throw error }
        }
    }

    func push(_ pcm: Data) throws -> String {
        let count = AVAudioFrameCount(pcm.count / 2)
        guard !failed, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count),
              let samples = buffer.int16ChannelData?[0] else { throw missing }
        buffer.frameLength = count
        pcm.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: pcm.count))
        input.continuation.yield(AnalyzerInput(buffer: buffer))
        return final + partial
    }

    func finish() async throws -> String {
        input.continuation.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        try await results?.value
        let text = final + partial
        guard let translation, !text.isEmpty else { return text }
        do { return try await translation.translate(text).targetText }
        catch { throw HarnessSetupError(code: "speech_translation_missing") }
    }

    func cancel() {
        input.continuation.finish()
        results?.cancel()
        Task { [analyzer] in await analyzer.cancelAndFinishNow() }
    }
}
#endif

// Keep the original "say" setting and voice names readable on upgrade. The
// system synthesizer writes PCM without starting a shell or a network client.
@MainActor private func synthesize(_ device: [String: Any], text: String) async throws -> Data {
    guard device["provider"] as? String == "macos", device["model"] as? String == "say",
          let name = device["voice"] as? String,
          let voice = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.name == name }) else { throw missing }
    let speaker = AVSpeechSynthesizer()
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = voice
    let stream = AsyncThrowingStream<AVAudioPCMBuffer, Error>.makeStream()
    speaker.write(utterance) { buffer in
        guard let pcm = buffer as? AVAudioPCMBuffer else { stream.continuation.finish(throwing: missing); return }
        if pcm.frameLength == 0 { stream.continuation.finish() }
        else { stream.continuation.yield(pcm) }
    }
    defer { speaker.stopSpeaking(at: .immediate); stream.continuation.finish() }
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("speech.wav")
    var output: AVAudioFile?
    var bytes = 0
    for try await pcm in stream.stream {
        try Task.checkCancellation()
        if output == nil {
            let settings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: pcm.format.sampleRate, AVNumberOfChannelsKey: pcm.format.channelCount,
                AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false]
            output = try AVAudioFile(forWriting: file, settings: settings, commonFormat: pcm.format.commonFormat,
                                     interleaved: pcm.format.isInterleaved)
        }
        bytes += Int(pcm.frameLength) * Int(pcm.format.channelCount) * 2
        guard bytes <= 24 * 1024 * 1024 else { throw invalid }
        try output?.write(from: pcm)
    }
    try Task.checkCancellation()
    output = nil
    guard bytes > 0 else { throw missing }
    return try Data(contentsOf: file)
}

@MainActor final class DeviceSpeech {
    private var capture: (id: String, stream: any DeviceTranscription, bytes: Int, sequence: Int)?
    private var finishing: Task<String, Error>?
    private var output: (id: String, task: Task<Data, Error>)?
    private var expiry: Task<Void, Never>?
    private var generation = 0

    private func expireCapture(after seconds: UInt64) {
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: seconds * 1_000_000_000) } catch { return }
            self?.cancelCapture()
        }
    }
    private func cancelCapture() {
        generation += 1
        expiry?.cancel()
        finishing?.cancel()
        finishing = nil
        capture?.stream.cancel()
        capture = nil
    }
    func stop() {
        cancelCapture()
        output?.task.cancel()
        output = nil
    }

    func request(_ input: [String: Any]) async throws -> Any {
        let body = input["body"] as? [String: Any] ?? [:]
        let device = (input["device"] as? [String: Any]) ?? (body["device"] as? [String: Any]) ?? [:]
        let id = body["id"] as? String
        switch input["path"] as? String {
        case "/providers":
            var dictation = false
            #if compiler(>=6.2)
            if #available(macOS 26, *) { dictation = true }
            #endif
            return ["dictation": dictation, "voices": true]
        case "/voices": return AVSpeechSynthesisVoice.speechVoices().map(\.name)
        case "/capture/start":
            cancelCapture()
            let ticket = generation
            let stream: any DeviceTranscription
            switch device["provider"] as? String {
            case "macos":
                #if compiler(>=6.2)
                if #available(macOS 26, *) { stream = try await SystemTranscription.start(device) }
                else { throw HarnessSetupError(code: "speech_requires_macos26") }
                #else
                throw HarnessSetupError(code: "speech_requires_macos26")
                #endif
            default: throw invalid
            }
            guard ticket == generation else { stream.cancel(); throw invalid }
            let session = UUID().uuidString
            capture = (session, stream, 0, 0)
            expireCapture(after: 45)
            return ["id": session, "sampleRate": 16000]
        case "/capture/push":
            guard let id, let current = capture, current.id == id, finishing == nil,
                  body["sequence"] as? Int == current.sequence, let audio = body["audio"] as? String,
                  audio.count <= 96000, let pcm = Data(base64Encoded: audio), !pcm.isEmpty,
                  pcm.count % 2 == 0, current.bytes + pcm.count <= 16000 * 2 * 300 else { throw invalid }
            capture?.bytes += pcm.count
            capture?.sequence += 1
            expireCapture(after: 45)
            let text = try await current.stream.push(pcm)
            guard capture?.id == id else { throw invalid }
            return ["text": text]
        case "/capture/finish":
            guard let id, let current = capture, current.id == id, finishing == nil else { throw invalid }
            defer { if capture?.id == id { cancelCapture() } }
            guard current.bytes > 0 else { return ["text": ""] }
            expireCapture(after: 180)
            let task = Task { try await current.stream.finish() }
            finishing = task
            let text = try await task.value
            guard capture?.id == id else { throw invalid }
            return ["text": text]
        case "/capture/cancel":
            if let id, capture?.id == id { cancelCapture() }
            return NSNull()
        case "/speech/start":
            guard let id, UUID(uuidString: id) != nil, let text = body["text"] as? String,
                  !text.isEmpty, text.utf16.count <= 4096, !text.contains("\0") else { throw invalid }
            output?.task.cancel()
            let task = Task { try await synthesize(device, text: text) }
            output = (id, task)
            defer { if output?.task == task { output = nil } }
            let audio = try await task.value
            guard !task.isCancelled else { throw invalid }
            return ["audio": audio.base64EncodedString()]
        case "/speech/cancel":
            if let id, output?.id == id { output?.task.cancel(); output = nil }
            return NSNull()
        default: throw invalid
        }
    }
}
