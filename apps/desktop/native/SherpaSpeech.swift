import Foundation

private let modelError = HarnessSetupError(code: "speech_model_invalid")
private let engineError = HarnessSetupError(code: "speech_engine_missing")
private let prefixes = ["/opt/homebrew", "/usr/local"]

// The renderer selects data only. Executables and the streaming adapter never come from a model folder.
struct SherpaModel {
    let name: String
    let arguments: [String]

    private let engines: SpeechEngines?

    init(_ device: [String: Any], tts: Bool, engines: SpeechEngines? = nil) throws {
        self.engines = engines
        guard let name = device["model"] as? String, let path = device["path"] as? String,
              path.hasPrefix("/"), !path.contains("\0"), !path.contains("\n"),
              tts == ["vits", "kokoro"].contains(name) else { throw modelError }
        self.name = name
        let files = FileManager.default
        let target = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        guard let properties = try? target.resourceValues(forKeys: [.isDirectoryKey, .volumeIsLocalKey]),
              properties.volumeIsLocal == true else { throw modelError }
        let folder = properties.isDirectory == true
        guard folder || name == "sense-voice" || name == "vits" else { throw modelError }
        let root = folder ? target : target.deletingLastPathComponent()
        func exists(_ file: String) -> Bool { files.fileExists(atPath: root.appendingPathComponent(file).path) }
        func require(_ file: String) throws -> String {
            let url = root.appendingPathComponent(file).resolvingSymlinksInPath()
            guard let info = try? url.resourceValues(forKeys: [.volumeIsLocalKey, .isRegularFileKey, .fileSizeKey]),
                  info.volumeIsLocal == true, info.isRegularFile == true, (info.fileSize ?? 0) > 0,
                  files.isReadableFile(atPath: url.path) else { throw modelError }
            return url.path
        }
        func espeak() throws -> String {
            for file in ["phontab", "phonindex", "phondata", "intonations"] {
                _ = try require("espeak-ng-data/" + file)
            }
            return root.appendingPathComponent("espeak-ng-data").path
        }
        func singleModel() throws -> String {
            guard !exists("voices.bin") else { throw modelError }
            let candidates = folder ? try files.contentsOfDirectory(atPath: root.path).filter {
                !$0.hasPrefix(".") && $0.lowercased().hasSuffix(".onnx")
            } : [target.lastPathComponent]
            guard candidates.count == 1, let file = candidates.first,
                  file.lowercased().hasSuffix(".onnx") else { throw modelError }
            return try require(file)
        }
        switch name {
        case "zipformer":
            // The bilingual Small release also contains alternate chunk sizes in subdirectories.
            let stem = exists("encoder-epoch-99-avg-1.int8.onnx") || exists("encoder-epoch-99-avg-1.onnx")
                ? "-epoch-99-avg-1" : ""
            func component(_ role: String) throws -> String {
                let base = role + stem
                // The bilingual Small int8 decoder drops words mid-stream on the release's own recordings.
                if role == "decoder", exists(base + ".onnx") { return try require(base + ".onnx") }
                return try require(base + (exists(base + ".int8.onnx") ? ".int8.onnx" : ".onnx"))
            }
            arguments = try [component("encoder"), component("decoder"), component("joiner"), require("tokens.txt")]
        case "whisper-base", "whisper-small":
            let size = name == "whisper-base" ? "base" : "small"
            let suffix = exists(size + "-encoder.int8.onnx") && exists(size + "-decoder.int8.onnx") ? ".int8.onnx" : ".onnx"
            arguments = try ["--whisper-encoder=" + require(size + "-encoder" + suffix),
                             "--whisper-decoder=" + require(size + "-decoder" + suffix),
                             "--tokens=" + require(size + "-tokens.txt"), "--whisper-task=transcribe"]
        case "sense-voice":
            arguments = try ["--tokens=" + require("tokens.txt"), "--sense-voice-model=" + singleModel()]
        case "vits":
            let phonemes = try exists("lexicon.txt") ? "--vits-lexicon=" + require("lexicon.txt") : "--vits-data-dir=" + espeak()
            arguments = try ["--vits-model=" + singleModel(), "--vits-tokens=" + require("tokens.txt"), phonemes]
        case "kokoro":
            func list(_ names: [String]) throws -> String {
                let paths = try names.map(require)
                guard paths.allSatisfy({ !$0.contains(",") }) else { throw modelError }
                return paths.joined(separator: ",")
            }
            // Speaker 3 is the first Chinese voice in kokoro-multi-lang-v1_1.
            var args = try ["--kokoro-model=" + require(exists("model.int8.onnx") ? "model.int8.onnx" : "model.onnx"),
                            "--kokoro-voices=" + require("voices.bin"), "--kokoro-tokens=" + require("tokens.txt"),
                            "--kokoro-lexicon=" + list(["lexicon-us-en.txt", "lexicon-zh.txt"]),
                            "--kokoro-data-dir=" + espeak(), "--sid=3"]
            let rules = ["phone-zh.fst", "date-zh.fst", "number-zh.fst"].filter(exists)
            if !rules.isEmpty { args.append("--tts-rule-fsts=" + (try list(rules))) }
            arguments = args
        default: throw modelError
        }
    }

    var module: String? {
        if let engines, engines.hasStream { return engines.module }
        return prefixes.map({ $0 + "/lib/node_modules/sherpa-onnx-node" }).first(where: {
            FileManager.default.isReadableFile(atPath: $0 + "/package.json")
        })
    }

    func executable() throws -> String {
        if name == "zipformer", let node = SpeechEngines.node { return node }
        let command = switch name {
        case "zipformer": "node"
        case "vits", "kokoro": "sherpa-onnx-offline-tts"
        default: "sherpa-onnx-offline"
        }
        if let binary = engines?.cli.appendingPathComponent("bin/" + command).path,
           name != "zipformer", FileManager.default.isExecutableFile(atPath: binary) { return binary }
        guard let binary = prefixes.map({ $0 + "/bin/" + command }).first(where: FileManager.default.isExecutableFile)
        else { throw engineError }
        return binary
    }

    // The 2.x CLI still accepts --vits-data-dir but ignores it. Only allow an
    // eSpeak-only directory when the installed command advertises active support.
    func validateVitsFrontend(help: String) throws {
        guard arguments.contains(where: { $0.hasPrefix("--vits-data-dir=") }) else { return }
        let option = help.split(separator: "\n").first {
            $0.split(whereSeparator: \.isWhitespace).first == "--vits-data-dir"
        }?.lowercased()
        guard let option, option.contains("espeak-ng"), !option.contains("deprecated"),
              !option.contains("ignored since") else {
            throw HarnessSetupError(code: "speech_vits_lexicon_required")
        }
    }

    // sherpa's Whisper recognizer discards frames past 29.5 s per WAV. Balance the
    // segments to avoid a tiny final fragment, then decode them all in one CLI call.
    func waveRanges(bytes: Int) -> [Range<Int>] {
        guard name.hasPrefix("whisper-") else { return [0..<bytes] }
        let samples = bytes / 2, limit = 29 * 16000
        let count = (samples + limit - 1) / limit
        return (0..<count).map { index in
            let start = (index * samples / count) * 2
            let end = ((index + 1) * samples / count) * 2
            return start..<end
        }
    }
}

// One network-denied process owns one transducer stream. Each PCM frame awaits its own
// hypothesis so a slow decoder cannot accumulate an unbounded input queue.
@MainActor final class ZipformerTranscription: DeviceTranscription {
    private let process = Process()
    private let input = Pipe(), output = Pipe()
    private let sandboxFailure: Task<Bool, Never>
    private var pending = false

    convenience init(_ model: SherpaModel) throws {
        guard let module = model.module else { throw engineError }
        try self.init(model, node: model.executable(), module: module)
    }

    init(_ model: SherpaModel, node: String, module: String) throws {
        guard let adapter = Bundle.main.path(forResource: "zipformer", ofType: "cjs") else { throw engineError }
        process.executableURL = URL(fileURLWithPath: "/usr/bin/sandbox-exec")
        process.arguments = ["-p", "(version 1)(allow default)(deny network*)", node, adapter, module] + model.arguments
        process.environment = ["PATH": "/usr/bin:/bin", "TMPDIR": try DesktopTemporaryDirectory.resolve().path]
        let errors = Pipe()
        process.standardError = errors
        process.standardInput = input
        process.standardOutput = output
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        try process.run()
        // Keep diagnostics out of the JSON stream. Drain stderr without retaining model logs.
        sandboxFailure = Task.detached { [reader = errors.fileHandleForReading] in
            let marker = Data(speechSandboxDiagnostic.utf8)
            var prefix = Data()
            while true {
                let bytes = reader.availableData
                if bytes.isEmpty { return prefix == marker }
                prefix.append(bytes.prefix(marker.count - prefix.count))
            }
        }
    }

    func push(_ pcm: Data) async throws -> String {
        guard !pending else { throw modelError }
        pending = true
        defer { pending = false }
        let writer = input.fileHandleForWriting, reader = output.fileHandleForReading
        let result = await Task.detached {
            try writer.write(contentsOf: Data((pcm.base64EncodedString() + "\n").utf8))
            var data = Data()
            repeat {
                let bytes = reader.availableData
                guard !bytes.isEmpty, data.count + bytes.count <= 1024 * 1024 else { throw modelError }
                data.append(bytes)
            } while data.last != 10
            return try JSONDecoder().decode(String.self, from: data)
        }.result
        if case .failure = result {
            if process.isRunning { process.terminate() }
            if await sandboxFailure.value {
                await Task.detached { [process] in process.waitUntilExit() }.value
                if process.terminationStatus == EX_OSERR { throw speechSandboxFailure }
            }
        }
        return try result.get()
    }

    func finish() async throws -> String { try await push(Data()) }

    func cancel() {
        if process.isRunning { process.terminate() }
    }
}
