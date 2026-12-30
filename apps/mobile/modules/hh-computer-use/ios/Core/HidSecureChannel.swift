import CryptoKit
import Foundation
import Security

enum HidChannelError: Error { case invalid, storage, keychain(OSStatus), exhausted }

// Keychain items never prompt, synchronise or migrate to another phone. Missing and
// inaccessible are distinct: only a missing item permits first-use enrollment.
struct HidBinding {
  typealias PrivateKey = P256.KeyAgreement.PrivateKey
  let identity: PrivateKey
  let peer: Data?
  let pin: (Data) throws -> Void

  static func load(_ id: UUID) throws -> Self {
    let match: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "HhComputerUse.BLE.v2",
      kSecAttrAccount as String: id.uuidString
    ]
    var query = match
    query[kSecReturnData as String] = true
    var value: CFTypeRef?
    switch SecItemCopyMatching(query as CFDictionary, &value) {
    case errSecSuccess:
      guard let data = value as? Data, data.count == 97 else { throw HidChannelError.storage }
      return Self(identity: try PrivateKey(rawRepresentation: data.prefix(32)),
                  peer: Data(data.suffix(65)), pin: { _ in throw HidChannelError.storage })
    case errSecItemNotFound:
      let key = PrivateKey()
      return Self(identity: key, peer: nil) { peer in
        var item = match
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = key.rawRepresentation + peer
        let result = SecItemAdd(item as CFDictionary, nil)
        guard result == errSecSuccess else { throw HidChannelError.keychain(result) }
      }
    case let result:
      throw HidChannelError.keychain(result)
    }
  }
}

// One instance per subscription. Only authenticated records ever reach HidReply.
// Sequence zero in each direction is reserved for transcript confirmation.
final class HidSecureChannel {
  private let binding: HidBinding
  private var ephemeral: HidBinding.PrivateKey?
  private var tx: SymmetricKey?
  private var rx: SymmetricKey?
  private var sent: UInt64 = 0
  private var received: UInt64 = 0
  let hello: Data
  var confirmed: Bool { rx != nil }

  init(binding: HidBinding, ephemeral: HidBinding.PrivateKey = .init(),
       nonce: Data = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }) {
    self.binding = binding
    self.ephemeral = ephemeral
    hello = Data([2, 1]) + nonce + binding.identity.publicKey.x963Representation
      + ephemeral.publicKey.x963Representation
  }

  func confirm(_ response: Data) throws -> Data {
    guard let ephemeral, response.count == 175, response.starts(with: [2, 2]) else {
      throw HidChannelError.invalid
    }
    let identity = response.subdata(in: 18..<83)
    guard binding.peer == nil || binding.peer == identity else { throw HidChannelError.invalid }
    let fixed = try binding.identity.sharedSecretFromKeyAgreement(
      with: P256.KeyAgreement.PublicKey(x963Representation: identity))
    let fresh = try ephemeral.sharedSecretFromKeyAgreement(
      with: P256.KeyAgreement.PublicKey(x963Representation: response.subdata(in: 83..<148)))
    let transcript = SHA256.hash(data: hello + response.prefix(148))
    let secrets = fixed.withUnsafeBytes { Data($0) } + fresh.withUnsafeBytes { Data($0) }
    let keys = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secrets),
                                      salt: Data(transcript), info: Data("HH-Touch/GATT/v2".utf8),
                                      outputByteCount: 32)
    let write = keys.withUnsafeBytes { SymmetricKey(data: $0.prefix(16)) }
    let read = keys.withUnsafeBytes { SymmetricKey(data: $0.suffix(16)) }
    guard try Self.open(Data(response.suffix(27)), key: read, sequence: 0) == Data([1]) else {
      throw HidChannelError.invalid
    }
    let proof = try Self.seal(Data([1]), key: write, sequence: 0)
    // Save before the device can commit its pin. A lost final write can be retried
    // with the same identity, even across process termination.
    if binding.peer == nil { try binding.pin(identity) }
    self.ephemeral = nil
    tx = write
    rx = read
    return proof
  }

  func command(_ bytes: Data) throws -> Data {
    guard let tx, (1...244).contains(bytes.count) else { throw HidChannelError.invalid }
    guard sent < UInt64.max else { throw HidChannelError.exhausted }
    let packet = try Self.seal(bytes, key: tx, sequence: sent + 1)
    sent += 1
    return packet
  }

  func status(_ record: Data) throws -> Data {
    guard let rx, record.count == 38 else { throw HidChannelError.invalid }
    guard received < UInt64.max else { throw HidChannelError.exhausted }
    let bytes = try Self.open(record, key: rx, sequence: received + 1)
    received += 1
    return bytes
  }

  private static func header(_ direction: UInt8, _ sequence: UInt64) -> Data {
    withUnsafeBytes(of: sequence.bigEndian) { Data([2, direction]) + Data($0) }
  }

  private static func seal(_ bytes: Data, key: SymmetricKey, sequence: UInt64) throws -> Data {
    let aad = header(0x10, sequence)
    let nonce = try AES.GCM.Nonce(data: Data([0, 0]) + aad)
    let box = try AES.GCM.seal(bytes, using: key, nonce: nonce, authenticating: aad)
    return aad + box.ciphertext + box.tag
  }

  private static func open(_ record: Data, key: SymmetricKey, sequence: UInt64) throws -> Data {
    let aad = header(0x11, sequence)
    guard record.starts(with: aad) else { throw HidChannelError.invalid }
    let nonce = try AES.GCM.Nonce(data: Data([0, 0]) + aad)
    let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: record.dropFirst(10).dropLast(16),
                                    tag: record.suffix(16))
    return try AES.GCM.open(box, using: key, authenticating: aad)
  }
}

// ATT fragments are untrusted. Only a complete, bounded record is authenticated.
struct HidFragments {
  private var bytes = Data()
  private var index: UInt8 = 0

  static func split(_ record: Data, limit: Int) throws -> [Data] {
    guard limit >= 20, (1...270).contains(record.count) else { throw HidChannelError.invalid }
    let size = min(limit, 244) - 2
    return stride(from: 0, to: record.count, by: size).map { offset in
      let last: UInt8 = offset + size >= record.count ? 0x80 : 0
      return Data([0xd2, UInt8(offset / size) | last]) + record.dropFirst(offset).prefix(size)
    }
  }

  mutating func append(_ fragment: Data) throws -> Data? {
    guard (3...244).contains(fragment.count), fragment.first == 0xd2,
          fragment[fragment.startIndex + 1] & 0x7f == index,
          bytes.count + fragment.count - 2 <= 270, index < 15 else {
      self = Self()
      throw HidChannelError.invalid
    }
    bytes.append(fragment.dropFirst(2))
    index += 1
    guard fragment[fragment.startIndex + 1] & 0x80 != 0 else { return nil }
    defer { self = Self() }
    return bytes
  }
}
