import AVFoundation
import XCTest
@testable import HhSpeech

final class SpeechTests: XCTestCase {
  func testMicrophonePCM16() throws {
    try checkConversion(from: 48000, to: 16000)
  }

  func testCloudPCM24() throws {
    try checkConversion(from: 44100, to: 24000)
  }

  private func checkConversion(from inputRate: Int, to rate: Int) throws {
    let finished = expectation(description: "Final samples delivered")
    var received = Data()
    let recorder = try XCTUnwrap(SpeechPCM(inputRate: Double(inputRate), rate: rate) { base64 in
      guard let base64, let data = Data(base64Encoded: base64) else { return XCTFail("Invalid audio") }
      XCTAssertLessThanOrEqual(base64.count, 96000)
      XCTAssertEqual(data.count % 2, 0)
      received.append(data)
    })
    let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: Double(inputRate), channels: 2))
    let input = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
    var frames = inputRate
    while frames > 0 {
      let count = min(frames, 1024)
      input.frameLength = AVAudioFrameCount(count)
      for index in 0..<count {
        input.floatChannelData?[0][index] = 0.25
        input.floatChannelData?[1][index] = 0
      }
      recorder.append(input)
      frames -= count
    }
    recorder.finish { finished.fulfill() }
    wait(for: [finished], timeout: 4)
    XCTAssertEqual(received.count / 2, rate, accuracy: 64)
    guard received.count > 201 else { return XCTFail("Missing PCM") }
    XCTAssertEqual(Int(received[200]) + Int(received[201]) * 256, 8192, accuracy: 12)
  }

  func testInvalidRecordingRateDoesNotRequestSpeechOrMicrophonePermission() {
    var reasons: [String] = []
    let session = DictationSession(id: "test", onLevel: { _ in }) { _, _, reason in
      reasons.append(reason)
    }
    session.prepareRecording(123)
    session.finish()
    session.cancel()
    XCTAssertEqual(reasons, ["unsupported"])
  }

  func testDecodeFailureSettlesOnlyOnce() {
    var result: [Bool] = []
    let player = SpeechPlayback(id: "test") { result.append($0) }
    player.play("AAAA")
    player.stop()
    XCTAssertEqual(result, [false])
  }

  func testWavePlaybackAndSessionRestore() {
    let audio = AVAudioSession.sharedInstance()
    let category = audio.category
    let mode = audio.mode
    let finished = expectation(description: "Playback complete")
    let player = SpeechPlayback(id: "test") { success in
      XCTAssertTrue(success)
      finished.fulfill()
    }
    // A tenth of a second of silence, 16 kHz mono PCM.
    var wave = Data("RIFF".utf8)
    func append<T: FixedWidthInteger>(_ value: T) {
      withUnsafeBytes(of: value.littleEndian) { wave.append(contentsOf: $0) }
    }
    append(UInt32(3236))
    wave.append(Data("WAVEfmt ".utf8))
    append(UInt32(16))
    append(UInt16(1))
    append(UInt16(1))
    append(UInt32(16000))
    append(UInt32(32000))
    append(UInt16(2))
    append(UInt16(16))
    wave.append(Data("data".utf8))
    append(UInt32(3200))
    wave.append(Data(count: 3200))
    player.play(wave.base64EncodedString())
    wait(for: [finished], timeout: 5)
    XCTAssertEqual(audio.category, category)
    XCTAssertEqual(audio.mode, mode)
    player.stop()
  }
}
