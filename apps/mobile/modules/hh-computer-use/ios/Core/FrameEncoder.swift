import CoreImage
import ImageIO
import UniformTypeIdentifiers
import os

enum FrameEncoder {
  // Leave room for the framework, existing IOSurfaces and ImageIO. Never copy the source at full size.
  static let budget = 50_000_000
  static let reserve = 20_000_000
  static let maxBytes = 512 * 1024
  static let previewMaxBytes = 2 * 1024 * 1024
  private static let context = CIContext(options: [.cacheIntermediates: false, .useSoftwareRenderer: true])
  private static let colorSpace = CGColorSpaceCreateDeviceRGB()
  private static let graySpace = CGColorSpaceCreateDeviceGray()

  static func footprint(peak: Bool = false) throws -> Int {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.stride)
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    guard result == KERN_SUCCESS else { throw CaptureError.unavailable }
    return peak ? Int(info.ledger_phys_footprint_peak) : Int(info.phys_footprint)
  }

  // Sample rows in place, including chroma planes. Never retain the ReplayKit buffer.
  static func fingerprint(_ buffer: CVPixelBuffer, orientation: CGImagePropertyOrientation,
                          settings: PreviewSettings) throws -> Int {
    guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess
    else { throw CaptureError.invalidFrame }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    var hash = Hasher()
    hash.combine(orientation.rawValue)
    hash.combine(settings.id)
    hash.combine(settings.resolution)
    hash.combine(settings.quality)
    hash.combine(settings.colorMode)
    hash.combine(CVPixelBufferGetWidth(buffer))
    hash.combine(CVPixelBufferGetHeight(buffer))
    hash.combine(CVPixelBufferGetPixelFormatType(buffer))
    let planes = CVPixelBufferGetPlaneCount(buffer)
    for plane in 0..<max(1, planes) {
      let base = planes == 0 ? CVPixelBufferGetBaseAddress(buffer) : CVPixelBufferGetBaseAddressOfPlane(buffer, plane)
      guard let base else { throw CaptureError.invalidFrame }
      let height = planes == 0 ? CVPixelBufferGetHeight(buffer) : CVPixelBufferGetHeightOfPlane(buffer, plane)
      let pitch = planes == 0 ? CVPixelBufferGetBytesPerRow(buffer) : CVPixelBufferGetBytesPerRowOfPlane(buffer, plane)
      for row in stride(from: 0, to: height, by: 4) {
        hash.combine(bytes: UnsafeRawBufferPointer(start: base.advanced(by: pitch * row), count: pitch))
      }
    }
    return hash.finalize()
  }

  static func encode(
    _ buffer: CVPixelBuffer, orientation: CGImagePropertyOrientation,
    for session: CaptureSession, limit: Int = budget, unchanged: Bool = false
  ) throws -> CapturedFrame {
    guard session.phase == .running, let request = session.request,
          request.expires > Date(), (0.1...1).contains(request.quality)
    else { throw CaptureError.denied }
    let shortEdge = request.preview?.settings.resolution ?? request.shortEdge ?? 720
    guard PreviewSettings.resolutions.contains(shortEdge), request.preview != nil || shortEdge <= 720 else { throw CaptureError.denied }
    let sourceWidth = Double(CVPixelBufferGetWidth(buffer))
    let sourceHeight = Double(CVPixelBufferGetHeight(buffer))
    let scale = min(1, Double(shortEdge) / min(sourceWidth, sourceHeight),
                    (request.preview == nil ? 1600 : Double(shortEdge * 20 / 9)) / max(sourceWidth, sourceHeight))
    let rotated = orientation.rawValue >= 5
    let width = Int((rotated ? sourceHeight : sourceWidth) * scale)
    let height = Int((rotated ? sourceWidth : sourceHeight) * scale)
    guard width > 0, height > 0 else { throw CaptureError.invalidFrame }
    let short = min(session.pointWidth, session.pointHeight)
    let long = max(session.pointWidth, session.pointHeight)
    let capturedAt = Int(Date().timeIntervalSince1970 * 1000)
    func result(_ jpeg: Data) -> CapturedFrame {
      CapturedFrame(requestID: request.id, jpeg: jpeg, width: width, height: height,
                    pointWidth: width > height ? long : short, pointHeight: width > height ? short : long,
                    orientation: orientation.rawValue, capturedAt: capturedAt)
    }
    if unchanged, request.preview != nil { return result(Data()) }
    let bytes = request.preview == nil ? maxBytes : previewMaxBytes
    // The input surface is already in the footprint. Reserve the RGBA target, two bounded JPEG
    // buffers and 4 MiB for ImageIO. The plist handoff runs after the render target is released.
    let required = request.preview == nil ? reserve : width * height * 4 + 2 * bytes + 4 * 1024 * 1024
    guard try footprint() < limit - required else { throw CaptureError.memoryLimit }
    // Simulator processes have no jetsam allowance and report zero.
    #if !targetEnvironment(simulator)
    guard os_proc_available_memory() > required else { throw CaptureError.memoryLimit }
    #endif
    let input = CIImage(cvPixelBuffer: buffer).oriented(orientation)
    let scaled = input.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    let gray = request.preview.map { $0.settings.colorMode == .grayscale } ?? (request.grayscale == true)
    defer { context.clearCaches() }
    guard let image = context.createCGImage(scaled, from: CGRect(x: 0, y: 0, width: width, height: height),
                                            format: gray ? .L8 : .RGBA8, colorSpace: gray ? graySpace : colorSpace)
    else { throw CaptureError.invalidFrame }
    let data = NSMutableData()
    guard let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw CaptureError.invalidFrame }
    CGImageDestinationAddImage(output, image, [
      kCGImageDestinationLossyCompressionQuality: request.quality
    ] as CFDictionary)
    guard CGImageDestinationFinalize(output), data.length <= bytes, try footprint() < limit - data.length * 2
    else { throw CaptureError.memoryLimit }
    return result(data as Data)
  }
}
