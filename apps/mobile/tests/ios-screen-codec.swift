import CoreMedia
import Foundation

// Compile with the capture extension sources on macOS. Synthetic pixels only.
@main
struct ScreenCodecFixture {
  static func main() throws {
    let directory = URL(fileURLWithPath: CommandLine.arguments[1])
    let width = 721, height = 1281
    var buffer: CVPixelBuffer?
    guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &buffer) == 0,
          let input = buffer else { throw CaptureError.unavailable }
    let video = PreviewVideoEncoder()
    let settings = PreviewSettings(intervalMs: 200)
    var session = CaptureSession(enabled: true, phase: .running, pointWidth: 390, pointHeight: 844)
    for codec in ["h264", "hevc"] {
      for index in 0..<4 {
        CVPixelBufferLockBaseAddress(input, [])
        let base = CVPixelBufferGetBaseAddress(input)!
        for row in 0..<height {
          let pixels = base.advanced(by: row * CVPixelBufferGetBytesPerRow(input))
            .assumingMemoryBound(to: UInt32.self)
          for column in 0..<width {
            let bar = column >= index * 50 && column < index * 50 + 40
            let dark = (row / 9 + column / 13) % 2 == 0
            pixels[column] = bar ? 0xffdd3311 : dark ? 0xff191919 : 0xffeeeeee
          }
        }
        CVPixelBufferUnlockBaseAddress(input, [])
        let ticket = PreviewTicket(settings: settings, frameSeq: index + 1,
          previousSeq: index == 0 ? nil : index, skipped: 0, rttMs: 0,
          codec: codec, forceKeyFrame: index == 3)
        session.request = FrameRequest(id: UUID(), expires: .distantFuture, quality: 0.55, preview: ticket)
        let frame = try FrameEncoder.encode(input, orientation: .up, for: session, limit: .max,
          video: video, pts: CMTime(value: Int64(index), timescale: 5))
        let copy = try PropertyListDecoder().decode(CapturedFrame.self, from: PropertyListEncoder().encode(frame))
        guard let packet = copy.video, frame.jpeg.isEmpty, packet.codec == codec,
              packet.keyFrame == (index == 0 || index == 3),
              packet.ptsUs == index * 200_000, frame.width == 720, frame.height == 1278,
              packet.data.starts(with: [0, 0, 0, 1]) else { throw CaptureError.invalidFrame }
        try packet.data.write(to: directory.appendingPathComponent("\(codec)-\(index).bin"))
        print(codec, index, frame.width, frame.height, packet.ptsUs, packet.keyFrame, packet.data.count,
              "hardware", String(describing: video.hardwareAccelerated))
      }
    }
    // Simulate a failed VT sample. The same capture must still return a usable JPEG.
    let fallback = try FrameEncoder.encode(input, orientation: .up, for: session, limit: .max,
                                          video: video, pts: .invalid)
    guard fallback.video == nil, fallback.jpeg.starts(with: [255, 216]) else { throw CaptureError.invalidFrame }
    print("JPEG fallback", fallback.jpeg.count)
  }
}
