import AppKit
import CryptoKit
import Foundation

// Only this native catalog selects downloads and executable locations. Model checksums
// are from k2-fsa/sherpa-onnx releases/{asr-models,tts-models}/checksum.txt.
struct SpeechArchive: Sendable {
    let url: URL
    let size: Int64
    let digest: String
    let folder: String

    init(_ name: String, _ size: Int64, _ digest: String, _ release: String) {
        let root = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
        self.url = URL(string: "\(root)/\(release)/\(name).tar.bz2")!
        self.size = size
        self.digest = digest
        self.folder = name
    }

    init(npm: String, size: Int64, digest: String) {
        self.url = URL(string: "https://registry.npmjs.org/\(npm)/-/\(npm)-2.0.4.tgz")!
        self.size = size
        self.digest = digest
        self.folder = npm
    }

    static let models = [
        "zipformer": SpeechArchive("sherpa-onnx-streaming-zipformer-small-bilingual-zh-en-2023-02-16", 458187351,
            "2b7c63322b32e5e0f2526043a1103366119ca58dd615cd7105a37c01db9553d7", "asr-models"),
        "sense-voice": SpeechArchive("sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17", 163002883,
            "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e", "asr-models"),
        "whisper-base": SpeechArchive("sherpa-onnx-whisper-base", 207557382,
            "911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de", "asr-models"),
        "whisper-small": SpeechArchive("sherpa-onnx-whisper-small", 639387718,
            "486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6", "asr-models"),
        "vits": SpeechArchive("vits-zh-aishell3", 146922607,
            "c476bd76d7a25171014bdc1e3a38422f5af2045f43852d90dc4df67660482e20", "tts-models"),
        "kokoro": SpeechArchive("kokoro-multi-lang-v1_1", 364855331,
            "b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed", "tts-models"),
    ]

    static let adapter = SpeechArchive(npm: "sherpa-onnx-node", size: 15399,
        digest: "0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a")
    #if arch(arm64)
    static let addon = SpeechArchive(npm: "sherpa-onnx-darwin-arm64", size: 10822267,
        digest: "a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0")
    static let cli = SpeechArchive("sherpa-onnx-v1.12.40-osx-arm64-shared", 25848598,
        "d01596a71a3bfd1722a7730e0512146686aaf5ecca8b85cc343f4342d0c9ab6c", "v1.12.40")
    #else
    static let addon = SpeechArchive(npm: "sherpa-onnx-darwin-x64", size: 12045255,
        digest: "59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f")
    static let cli = SpeechArchive("sherpa-onnx-v1.12.40-osx-x64-shared", 28851662,
        "ecc6ba873f1a85df316f842a21a93fbe9475f25d5370a532ccf52c81a7ece26e", "v1.12.40")
    #endif

    func extract(_ file: URL, into target: URL) async throws {
        let invalid = HarnessSetupError(code: "verification")
        guard try file.resourceValues(forKeys: [.fileSizeKey]).fileSize == Int(size) else { throw invalid }
        let input = try FileHandle(forReadingFrom: file)
        defer { try? input.close() }
        var hash = SHA256()
        while let bytes = try input.read(upToCount: 1024 * 1024), !bytes.isEmpty {
            try Task.checkCancellation()
            hash.update(data: bytes)
        }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == digest else { throw invalid }
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let result = try await DesktopCommand.command("/usr/bin/tar",
            ["-xf", file.path, "-C", target.path, "--strip-components", "1", "--no-same-owner"],
            env: ["PATH": "/usr/bin:/bin"], cancellable: true, timeoutSeconds: 300)
        guard result.code == 0, !result.timedOut else { throw HarnessSetupError(code: "install") }
    }
}

struct SpeechEngines: Sendable {
    let root: URL
    var cli: URL { root.appendingPathComponent(SpeechArchive.cli.folder) }
    var streaming: URL { root.appendingPathComponent("streaming-2.0.4") }
    var module: String { streaming.appendingPathComponent(SpeechArchive.adapter.folder).path }
    var hasStream: Bool {
        let files = FileManager.default
        return files.isReadableFile(atPath: module + "/package.json") &&
            files.isReadableFile(atPath: streaming.appendingPathComponent(SpeechArchive.addon.folder + "/sherpa-onnx.node").path)
    }
    static var node: String? {
        let bundled = Bundle.main.resourceURL?.appendingPathComponent("bin/node").path
        return [bundled, "/opt/homebrew/bin/node", "/usr/local/bin/node"].compactMap { $0 }.first(where: FileManager.default.isExecutableFile)
    }
}

@MainActor final class SpeechResources {
    private let engines: SpeechEngines
    private let session: URLSession
    private var job: Task<Void, Never>?
    private var active: String?
    private var phase = ""
    private var total: Int64 = 0, completed: Int64 = 0
    private var failures: [String: String] = [:]

    init(root: URL, configuration: URLSessionConfiguration = .ephemeral) {
        engines = SpeechEngines(root: root)
        configuration.urlCredentialStorage = nil
        configuration.httpCookieStorage = nil
        configuration.timeoutIntervalForResource = 1800
        session = URLSession(configuration: configuration)
    }

    func stop() { job?.cancel() }

    func request(_ action: String, body: [String: Any]) async throws -> [String: Any] {
        guard let name = body["model"] as? String, let archive = SpeechArchive.models[name] else {
            throw HarnessSetupError(code: "speech_model_invalid")
        }
        let tts = name == "kokoro" || name == "vits"
        let managed = engines.root.appendingPathComponent(archive.folder)
        var path = body["local"] as? String ?? ""
        if action == "/resources/choose" {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = name == "vits" || name == "sense-voice"
            guard await panel.begin() == .OK, let picked = panel.url else { return ["state": "cancelled"] }
            path = picked.path
        }
        let streaming = name == "zipformer"
        let cli = engines.cli.appendingPathComponent("bin/" + (tts ? "sherpa-onnx-offline-tts" : "sherpa-onnx-offline"))
        let needsEngine = streaming ? !engines.hasStream : !FileManager.default.isExecutableFile(atPath: cli.path)
        var selected = path.isEmpty ? managed.path : path
        var model = try? SherpaModel(["model": name, "path": selected], tts: tts, engines: engines)
        if action == "/resources/choose" {
            guard model != nil else { return ["state": "invalid"] }
            failures[name] = nil
        } else if model == nil && selected != managed.path {
            selected = managed.path
            model = try? SherpaModel(["model": name, "path": selected], tts: tts, engines: engines)
        }
        let ready = model.map { (try? $0.executable()) != nil && (!streaming || $0.module != nil) } ?? false
        let needsModel = model == nil
        let bytes = (needsModel ? archive.size : 0) +
            (needsEngine ? (streaming ? SpeechArchive.adapter.size + SpeechArchive.addon.size : SpeechArchive.cli.size) : 0)
        if streaming && SpeechEngines.node == nil { return ["state": "unavailable"] }
        if action == "/resources/install", job == nil, !ready {
            failures[name] = nil
            active = name
            total = bytes
            completed = 0
            phase = "downloading"
            job = Task {
                defer { self.job = nil; self.active = nil }
                do {
                    if needsEngine {
                        if streaming {
                            try await install([.adapter, .addon], at: engines.streaming)
                        } else {
                            try await install([.cli], at: engines.cli)
                        }
                    }
                    if needsModel { try await install([archive], at: managed, model: name) }
                } catch {
                    if !Task.isCancelled { failures[name] = (error as? HarnessSetupError)?.code ?? (error is URLError ? "network" : "install") }
                }
            }
        }
        if active == name {
            let received = await session.allTasks.first?.countOfBytesReceived ?? 0
            return ["state": phase, "received": min(total, completed + received), "bytes": total]
        }
        if ready { return ["state": "ready", "path": selected, "managed": selected == managed.path] }
        if active != nil { return ["state": "busy"] }
        if let failure = failures[name] { return ["state": "failed", "error": failure, "bytes": bytes] }
        return ["state": model == nil ? "missing" : "engine", "bytes": bytes, "path": model == nil ? "" : selected]
    }

    private func install(_ archives: [SpeechArchive], at destination: URL, model: String? = nil) async throws {
        let files = FileManager.default
        let staging = engines.root.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at: staging, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: staging) }
        for archive in archives {
            phase = "downloading"
            let file: URL, response: URLResponse
            do { (file, response) = try await session.download(from: archive.url) }
            catch { throw HarnessSetupError(code: "network") }
            defer { try? files.removeItem(at: file) }
            guard (response as? HTTPURLResponse)?.statusCode == 200, response.url?.scheme == "https" else {
                throw HarnessSetupError(code: "network")
            }
            completed += archive.size
            phase = "verifying"
            let target = archives.count == 1 ? staging : staging.appendingPathComponent(archive.folder)
            let unpack = Task.detached(priority: .utility) { try await archive.extract(file, into: target) }
            try await withTaskCancellationHandler { try await unpack.value } onCancel: { unpack.cancel() }
        }
        try Task.checkCancellation()
        if let model {
            _ = try SherpaModel(["model": model, "path": staging.path], tts: model == "vits" || model == "kokoro")
        }
        if files.fileExists(atPath: destination.path) {
            _ = try files.replaceItemAt(destination, withItemAt: staging)
        } else {
            try files.moveItem(at: staging, to: destination)
        }
    }
}
