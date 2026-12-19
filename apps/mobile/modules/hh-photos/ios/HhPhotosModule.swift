import ExpoModulesCore
import Foundation
import ImageIO
import Photos

public final class HhPhotosModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HhPhotos")

    AsyncFunction("saveImage") { (base64: String) async throws -> String in
      guard let data = Data(base64Encoded: base64),
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            CGImageSourceGetCount(source) > 0 else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
      guard status == .authorized || status == .limited else { return "denied" }

      // Keep original pixels, animation and metadata instead of saving a rendered preview.
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
      }
      return "saved"
    }
  }
}
