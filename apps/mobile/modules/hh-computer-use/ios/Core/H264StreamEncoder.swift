import CoreImage
import Foundation
import VideoToolbox

// The original sample carries AVCC/HVCC length-prefixed NAL units, parameter sets and PTS.
// Only materialize Annex B for a consumer that needs start codes.
struct EncodedVideoFrame {
  let sample: CMSampleBuffer

  var isKeyFrame: Bool {
    sample.sampleAttachments.first?[.notSync] as? Bool != true
  }

  func annexB() throws -> Data {
    guard let format = sample.formatDescription, let header = format.nalUnitHeaderLength,
          [1, 2, 4].contains(header), let block = sample.dataBuffer, !block.isEmpty
    else { throw CaptureError.invalidFrame }
    let startCode: [UInt8] = [0, 0, 0, 1]
    var data = Data(capacity: block.dataLength)
    if isKeyFrame {
      guard !format.parameterSets.isEmpty else { throw CaptureError.invalidFrame }
      for parameter in format.parameterSets {
        data.append(contentsOf: startCode)
        data.append(parameter)
      }
    }
    try block.withContiguousStorage { bytes in
      var cursor = 0
      while cursor < bytes.count {
        guard header <= bytes.count - cursor else { throw CaptureError.invalidFrame }
        let length = bytes[cursor..<(cursor + header)].reduce(0) { ($0 << 8) | Int($1) }
        cursor += header
        guard length > 0, length <= bytes.count - cursor else { throw CaptureError.invalidFrame }
        data.append(contentsOf: startCode)
        data.append(contentsOf: bytes[cursor..<(cursor + length)])
        cursor += length
      }
    }
    return data
  }
}

// One instance per geometry on the serial capture queue. Recreate on rotation or codec change.
final class VideoStreamEncoder {
  enum Codec: String {
    case h264, hevc

    var type: CMVideoCodecType { self == .h264 ? kCMVideoCodecType_H264 : kCMVideoCodecType_HEVC }
    var profile: CFString {
      self == .h264 ? kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel : kVTProfileLevel_HEVC_Main_AutoLevel
    }
  }

  struct EncoderError: Error {
    let status: OSStatus
  }

  private let session: VTCompressionSession
  private let width: Int
  private let height: Int
  private let duration: CMTime
  private let limit: Int
  private var lastPTS: CMTime?
  private(set) var hardwareAccelerated: Bool?

  init(codec: Codec, width: Int, height: Int, fps: Int32, bitRate: Int,
       keyFrameInterval: Int, limit: Int = FrameEncoder.budget) throws {
    guard let w = Int32(exactly: width), let h = Int32(exactly: height),
          w > 0, h > 0, w.isMultiple(of: 2), h.isMultiple(of: 2),
          fps > 0, bitRate > 0, keyFrameInterval > 0 else { throw CaptureError.invalidFrame }
    try FrameEncoder.checkMemory(reserving: FrameEncoder.reserve, limit: limit)
    // Older iOS supports VTCompressionSession but not the hardware selection properties.
    var spec: CFDictionary?
    if #available(iOS 17.4, macOS 12.0, *) {
      spec = [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true] as CFDictionary
    }
    var created: VTCompressionSession?
    try Self.check(VTCompressionSessionCreate(
      allocator: nil, width: w, height: h, codecType: codec.type,
      encoderSpecification: spec, imageBufferAttributes: nil,
      compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &created))
    guard let created else { throw CaptureError.unavailable }
    do {
      try Self.check(VTSessionSetProperties(created, propertyDictionary: [
        kVTCompressionPropertyKey_RealTime: true,
        kVTCompressionPropertyKey_AllowFrameReordering: false,
        kVTCompressionPropertyKey_ProfileLevel: codec.profile,
        kVTCompressionPropertyKey_ExpectedFrameRate: fps,
        kVTCompressionPropertyKey_AverageBitRate: bitRate,
        kVTCompressionPropertyKey_MaxKeyFrameInterval: keyFrameInterval
      ] as CFDictionary))
      try Self.check(VTCompressionSessionPrepareToEncodeFrames(created))
      if #available(iOS 17.4, macOS 12.0, *) {
        var hardware: Unmanaged<CFBoolean>?
        if VTSessionCopyProperty(created, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
                                 allocator: nil, valueOut: &hardware) == noErr, let hardware {
          hardwareAccelerated = CFBooleanGetValue(hardware.takeRetainedValue())
        }
      }
    } catch {
      VTCompressionSessionInvalidate(created)
      throw error
    }
    self.session = created
    self.width = width
    self.height = height
    self.duration = CMTime(value: 1, timescale: fps)
    self.limit = limit
  }

  deinit { VTCompressionSessionInvalidate(session) }

  private static func check(_ status: OSStatus) throws {
    if status != noErr { throw EncoderError(status: status) }
  }

  // VT may invoke the handler on another thread. CompleteFrames joins it before we read the result.
  private final class Output: @unchecked Sendable {
    var result: Result<EncodedVideoFrame, Error> = .failure(CaptureError.unavailable)
  }

  func encode(_ buffer: CVPixelBuffer, pts: CMTime, forceKeyFrame: Bool = false) throws -> EncodedVideoFrame {
    let format = CVPixelBufferGetPixelFormatType(buffer)
    guard format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
            format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
          CVPixelBufferGetWidth(buffer) == width, CVPixelBufferGetHeight(buffer) == height,
          pts.isNumeric, lastPTS.map({ pts > $0 }) ?? true else { throw CaptureError.invalidFrame }
    try FrameEncoder.checkMemory(reserving: FrameEncoder.reserve, limit: limit)
    let output = Output()
    let options = forceKeyFrame ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    try Self.check(VTCompressionSessionEncodeFrame(
      session, imageBuffer: buffer, presentationTimeStamp: pts, duration: duration,
      frameProperties: options, infoFlagsOut: nil
    ) { status, flags, sample in
      if status != noErr {
        output.result = .failure(EncoderError(status: status))
      } else if !flags.contains(.frameDropped), let sample, sample.dataReadiness == .ready {
        output.result = .success(EncodedVideoFrame(sample: sample))
      }
    })
    lastPTS = pts
    // Bound the extension to a single in-flight surface. Never enqueue or copy the capture pixels.
    try Self.check(VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: pts))
    let frame = try output.result.get()
    try FrameEncoder.checkMemory(reserving: frame.sample.totalSampleSize * 2, limit: limit)
    return frame
  }
}

// The serial capture queue owns one encoder and one resized NV12 surface.
// No raw sample is transferred to the host app.
final class PreviewVideoEncoder {
  private struct Configuration: Equatable {
    let codec: VideoStreamEncoder.Codec
    let width: Int
    let height: Int
    let orientation: UInt32
    let settings: PreviewSettings
  }

  private var active: Configuration?
  private var encoder: VideoStreamEncoder?
  private var surface: CVPixelBuffer?
  var hardwareAccelerated: Bool? { encoder?.hardwareAccelerated }

  func reset() {
    active = nil
    encoder = nil
    surface = nil
  }

  func encode(_ input: CIImage, context: CIContext, frame: CapturedFrame, ticket: PreviewTicket,
              pts: CMTime, limit: Int) throws -> CapturedFrame {
    guard let name = ticket.codec, let codec = VideoStreamEncoder.Codec(rawValue: name) else {
      throw CaptureError.unavailable
    }
    let width = frame.width & ~1
    let height = frame.height & ~1
    let config = Configuration(codec: codec, width: width, height: height,
                               orientation: frame.orientation, settings: ticket.settings)
    if active != config {
      reset()
      let fps = max(1, 1000 / ticket.settings.intervalMs)
      encoder = try VideoStreamEncoder(codec: codec, width: width, height: height, fps: Int32(fps),
        bitRate: Int(Double(width * height) * ticket.settings.compression * 2),
        keyFrameInterval: fps * 2, limit: limit)
      guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &surface) == kCVReturnSuccess
      else { throw CaptureError.unavailable }
      active = config
    }
    guard let encoder, let surface else { throw CaptureError.unavailable }
    let image = ticket.settings.colorMode == .grayscale
      ? input.applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 0]) : input
    context.render(image, to: surface, bounds: CGRect(x: 0, y: 0, width: width, height: height),
                   colorSpace: CGColorSpaceCreateDeviceRGB())
    let encoded = try encoder.encode(surface, pts: pts, forceKeyFrame: ticket.forceKeyFrame == true)
    let packet = VideoPacket(codec: name, keyFrame: encoded.isKeyFrame,
                             ptsUs: pts.convertScale(1_000_000, method: .default).value,
                             data: try encoded.annexB())
    guard packet.data.count <= FrameEncoder.previewMaxBytes else { throw CaptureError.memoryLimit }
    return CapturedFrame(requestID: frame.requestID, jpeg: Data(), width: width, height: height,
                         pointWidth: frame.pointWidth, pointHeight: frame.pointHeight,
                         orientation: frame.orientation, capturedAt: frame.capturedAt, video: packet)
  }
}
