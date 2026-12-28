import AVFoundation
import Foundation
#if compiler(>=6.2)
import Translation
#endif

@main struct TestDeviceSpeech {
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
        if CommandLine.arguments.count == 1 {
            let providers = try await request("/providers") as! [String: Bool]
            precondition(providers["voices"] == true && providers["sherpa"] == nil)
            try await expectFailure(["speech_session_invalid"]) {
                try await request("/capture/start", device: ["provider": "sherpa", "model": "zipformer"])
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
        let config: [String: Any] = ["provider": "macos", "language": CommandLine.arguments[2], "model": kind, "translate": translate]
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
        precondition(partial && !text.isEmpty)
        if translate {
            precondition(text.contains(CommandLine.arguments[2] == "zh-CN" ? "apple" : "苹果"))
            print("offline translation returned the expected target language")
        }
        print("progressive and final recognition passed")
    }
}
