import AVFoundation
import Foundation
import CryptoKit
#if compiler(>=6.2)
import Translation
#endif

@main struct TestDeviceSpeech {
    // File-layout fixtures exercise argument construction only, never inference.
    @MainActor static func checkModelDirectories(expectSandboxDenial: Bool = false) async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: dir) }
        func files(_ names: String...) throws {
            for name in names {
                let target = dir.appendingPathComponent(name)
                try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                try Data([42]).write(to: target)
            }
        }
        func model(_ name: String, file: String? = nil) throws -> SherpaModel {
            let path = file.map { dir.appendingPathComponent($0).path } ?? dir.path
            return try SherpaModel(["model": name, "path": path], tts: ["vits", "kokoro"].contains(name))
        }
        try files("model.onnx", "tokens.txt")
        let original = try model("sense-voice")
        precondition(original.arguments.contains("--sense-voice-model=" + dir.resolvingSymlinksInPath().path + "/model.onnx"))
        precondition((try? model("vits")) == nil && (try? model("kokoro")) == nil)
        try files("lexicon.txt")
        let vits = try model("vits")
        precondition(vits.arguments.contains { $0.hasPrefix("--vits-lexicon=") })
        let legacyHelp = "  --vits-data-dir             : Path to the directory containing dict for espeak-ng. If it is given, --vits-lexicon is ignored."
        let currentHelp = "  --vits-data-dir             : Deprecated. Ignored since v2.0.0: espeak-ng is no longer used."
        try vits.validateVitsFrontend(help: currentHelp)
        try FileManager.default.removeItem(at: dir.appendingPathComponent("lexicon.txt"))
        try files("espeak-ng-data/phontab", "espeak-ng-data/phonindex", "espeak-ng-data/phondata")
        precondition((try? model("vits")) == nil)
        try files("espeak-ng-data/intonations")
        let piper = try model("vits")
        try piper.validateVitsFrontend(help: legacyHelp)
        for help in [currentHelp, "", "  --kokoro-data-dir : Path for espeak-ng."] {
            do {
                try piper.validateVitsFrontend(help: help)
                fatalError("Unsupported eSpeak-only VITS directory was accepted")
            } catch let error as HarnessSetupError {
                precondition(error.code == "speech_vits_lexicon_required")
            }
        }
        try FileManager.default.removeItem(at: dir.appendingPathComponent("espeak-ng-data"))
        try files("lexicon.txt")
        try files("base-encoder.int8.onnx", "base-decoder.int8.onnx", "small-tokens.txt")
        precondition((try? model("whisper-base")) == nil && (try? model("whisper-small")) == nil)
        precondition((try? model("sense-voice")) == nil)
        let explicit = try model("sense-voice", file: "model.onnx")
        precondition(explicit.arguments == original.arguments)
        try files("base-tokens.txt", "small-encoder.onnx", "small-decoder.onnx")
        for size in ["base", "small"] {
            let whisper = try model("whisper-" + size)
            precondition(whisper.arguments.contains { $0.hasPrefix("--whisper-decoder=") && $0.contains(size + "-decoder") })
            precondition(whisper.arguments.contains("--whisper-task=transcribe"))
            let bytes = 65 * 32000 + 2
            let parts = whisper.waveRanges(bytes: bytes)
            precondition(parts.count == 3 && parts.first?.lowerBound == 0 && parts.last?.upperBound == bytes)
            precondition(parts.allSatisfy { $0.count.isMultiple(of: 2) && $0.count <= 29 * 32000 })
            precondition(zip(parts, parts.dropFirst()).allSatisfy { $0.upperBound == $1.lowerBound })
        }
        try files("encoder-epoch-99-avg-1.int8.onnx", "decoder-epoch-99-avg-1.int8.onnx")
        precondition((try? model("zipformer")) == nil)
        try files("joiner-epoch-99-avg-1.int8.onnx")
        let quantized = try model("zipformer")
        precondition(quantized.arguments[1].hasSuffix("/decoder-epoch-99-avg-1.int8.onnx"))
        try files("encoder-epoch-99-avg-1.onnx", "decoder-epoch-99-avg-1.onnx", "joiner-epoch-99-avg-1.onnx")
        let zipformer = try model("zipformer")
        precondition(zipformer.arguments.map { URL(fileURLWithPath: $0).lastPathComponent } ==
            ["encoder-epoch-99-avg-1.int8.onnx", "decoder-epoch-99-avg-1.onnx", "joiner-epoch-99-avg-1.int8.onnx", "tokens.txt"])
        if let node = ProcessInfo.processInfo.environment["HH_TEST_NODE"],
           let module = ProcessInfo.processInfo.environment["HH_TEST_STREAM_FIXTURE"] {
            let stream = try ZipformerTranscription(zipformer, node: node, module: module)
            defer { stream.cancel() }
            if expectSandboxDenial {
                do {
                    _ = try await stream.push(Data([0, 128, 0, 64]))
                    fatalError("Unexpected nested streaming sandbox success")
                } catch let error as HarnessSetupError {
                    precondition(error.code == "speech_sandbox_failed")
                }
                print("Streaming sandbox denial reported")
                return
            }
            let first = try await stream.push(Data([0, 128, 0, 64]))
            let second = try await stream.push(Data(count: 48000))
            let final = try await stream.finish()
            precondition(first == "partial 2" && second == "partial 24002" && final == "final 28802")
            print("streaming transport fixture passed")
        }
        try files("voices.bin", "lexicon-us-en.txt", "lexicon-zh.txt", "espeak-ng-data/phontab",
                  "espeak-ng-data/phonindex", "espeak-ng-data/phondata")
        precondition((try? model("kokoro")) == nil && (try? model("vits", file: "model.onnx")) == nil)
        try files("espeak-ng-data/intonations", "number-zh.fst", "model.int8.onnx")
        let kokoro = try model("kokoro")
        precondition(kokoro.arguments.contains { $0.hasPrefix("--kokoro-model=") && $0.hasSuffix("/model.int8.onnx") })
        precondition(kokoro.arguments.contains { $0.hasPrefix("--tts-rule-fsts=") && $0.hasSuffix("/number-zh.fst") })
        precondition(kokoro.arguments.contains("--sid=3"))
    }

    @MainActor static func checkManagedResources() async throws {
        let files = FileManager.default
        let dir = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let source = dir.appendingPathComponent("source")
        let root = dir.appendingPathComponent("managed")
        try files.createDirectory(at: source, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: dir) }
        let speech = DeviceSpeech(root: root)
        defer { speech.stop() }
        let providers = try await speech.request(["path": "/providers"]) as! [String: Bool]
        precondition(providers["sherpa"] == true && providers["voices"] == true)
        func status() async throws -> [String: Any] {
            try await speech.request(["path": "/resources/status", "body": ["model": "sense-voice"]]) as! [String: Any]
        }
        let first = try await status()
        precondition(first["state"] as? String == "missing" && !files.fileExists(atPath: root.path))
        do {
            _ = try await speech.request(["path": "/resources/install", "body": ["model": "../other"]])
            fatalError("Unexpected model outside native catalog")
        } catch let error as HarnessSetupError { precondition(error.code == "speech_model_invalid") }

        for name in ["model.onnx", "tokens.txt"] {
            try Data("layout only".utf8).write(to: source.appendingPathComponent(name))
        }
        let file = dir.appendingPathComponent("fixture.tar")
        let result = try await DesktopCommand.command("/usr/bin/tar", ["-cf", file.path, "-C", dir.path, "source"], env: [:])
        precondition(result.code == 0)
        let data = try Data(contentsOf: file)
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let archive = SpeechArchive("fixture", Int64(data.count), digest, "fixtures")
        let target = root.appendingPathComponent(SpeechArchive.models["sense-voice"]!.folder)
        try Data(repeating: 0, count: data.count).write(to: file)
        do {
            try await archive.extract(file, into: target)
            fatalError("A bad digest must never install")
        } catch let error as HarnessSetupError { precondition(error.code == "verification") }
        precondition(!files.fileExists(atPath: target.path))
        try data.write(to: file)
        try await archive.extract(file, into: target)
        let local = try await status()
        precondition(["engine", "ready"].contains(local["state"] as? String ?? "") && local["path"] as? String == target.path)
        print("Managed speech catalog, integrity and directory layout passed")
    }

    @MainActor static func main() async throws {
        let speech = DeviceSpeech()
        defer { speech.stop() }
        func request(_ path: String, device: [String: Any] = [:], body: [String: Any] = [:]) async throws -> Any {
            try await speech.request(["path": path, "device": device, "body": body])
        }
        func expectFailure(_ codes: [String], _ operation: () async throws -> Any) async throws {
            do { _ = try await operation(); fatalError("Unexpected speech success") }
            catch let error as HarnessSetupError { precondition(codes.contains(error.code)) }
        }
        let output: [String: Any] = ["id": UUID().uuidString, "text": "Testing offline speech."]
        if CommandLine.arguments.dropFirst().first == "--nested-sandbox" {
            try await checkModelDirectories(expectSandboxDenial: true)
            try await expectFailure(["speech_sandbox_failed"]) { try await request("/voices") }
            try await expectFailure(["speech_sandbox_failed"]) {
                try await request("/speech/start", device: ["provider": "macos", "model": "say", "voice": "Samantha"], body: output)
            }
            print("System voice sandbox denial reported")
            return
        }
        if CommandLine.arguments.dropFirst().first == "--synthesize" {
            let config: [String: Any] = ["provider": "sherpa", "model": "vits", "path": CommandLine.arguments[2]]
            let body: [String: Any] = ["id": UUID().uuidString, "text": "你好，今天天气很好。我们现在测试语音合成。"]
            let reply = try await request("/speech/start", device: config, body: body) as! [String: String]
            let bytes = Data(base64Encoded: reply["audio"]!)!
            let outputURL = URL(fileURLWithPath: CommandLine.arguments[3])
            try bytes.write(to: outputURL)
            let file = try AVAudioFile(forReading: outputURL)
            precondition(Double(file.length) > file.processingFormat.sampleRate * 0.5)
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
            try file.read(into: buffer)
            let samples = UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))
            precondition(samples.contains { abs($0) > 0.01 })
            print("VITS returned non-silent audio")
            return
        }
        if CommandLine.arguments.count == 1 {
            try await checkModelDirectories()
            try await checkManagedResources()
            for model in ["sense-voice", "zipformer", "whisper-base", "whisper-small", "vits", "kokoro"] {
                let missing = ["provider": "sherpa", "model": model, "path": "/missing-\(UUID().uuidString).onnx"]
                try await expectFailure(["speech_model_invalid"]) {
                    try await request(["vits", "kokoro"].contains(model) ? "/speech/start" : "/capture/start", device: missing, body: output)
                }
            }
            let voices = try await request("/voices") as! [String]
            precondition(!voices.isEmpty)
            try await expectFailure(["speech_resources_missing"]) {
                try await request("/speech/start", device: ["provider": "macos", "model": "say", "voice": UUID().uuidString], body: output)
            }
            let selected = voices.contains("Samantha") ? "Samantha" : voices[0]
            let reply = try await request("/speech/start", device: ["provider": "macos", "model": "say", "voice": selected], body: output) as! [String: String]
            let data = Data(base64Encoded: reply["audio"]!)!
            precondition(data.count > 4096 && data.starts(with: "RIFF".utf8) && data.dropFirst(4096).contains { $0 != 0 })
            #if compiler(>=6.2)
            if #available(macOS 26, *),
               await LanguageAvailability().status(from: Locale.Language(identifier: "zh-Hans"), to: Locale.Language(identifier: "en")) != .installed {
                try await expectFailure(["speech_translation_missing"]) {
                    try await request("/capture/start", device: ["provider": "macos", "model": "dictation", "language": "zh-CN", "translate": true])
                }
                print("missing translation assets prevented capture")
            }
            #endif
            print("offline synthesis and missing resources passed")
            return
        }

        // Optional local acceptance uses preinstalled assets, never a model download.
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]), commonFormat: .pcmFormatInt16, interleaved: true)
        precondition(file.processingFormat.sampleRate == 16000 && file.processingFormat.channelCount == 1)
        let kind = CommandLine.arguments[3]
        let translate = CommandLine.arguments.last == "--translate"
        let config: [String: Any] = kind == "sense-voice"
            ? ["provider": "sherpa", "model": kind, "path": CommandLine.arguments[4]]
            : ["provider": "macos", "language": CommandLine.arguments[2], "model": kind, "translate": translate]
        let first = try await request("/capture/start", device: config) as! [String: Any]
        _ = try await request("/capture/cancel", body: first)
        try await expectFailure(["speech_session_invalid"]) { try await request("/capture/finish", body: first) }
        let session = try await request("/capture/start", device: config) as! [String: Any]
        let id = session["id"] as! String
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 1600)!
        var sequence = 0, partial = false
        while file.framePosition < file.length {
            try file.read(into: buffer)
            let pcm = Data(bytes: buffer.int16ChannelData![0], count: Int(buffer.frameLength) * 2)
            let result = try await request("/capture/push", body: ["id": id, "sequence": sequence,
                "audio": pcm.base64EncodedString()]) as! [String: String]
            partial = partial || !result["text"]!.isEmpty
            sequence += 1
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let reply = try await request("/capture/finish", body: ["id": id]) as! [String: String]
        let text = reply["text"]!.lowercased()
        if kind == "sense-voice" {
            precondition(!partial && text.contains("天气"))
            print("SenseVoice recognized the expected words")
            return
        }
        precondition(partial && !text.isEmpty)
        if translate {
            precondition(text.contains(CommandLine.arguments[2] == "zh-CN" ? "apple" : "苹果"))
            print("offline translation returned the expected target language")
        }
        print("progressive and final recognition passed")
    }
}
