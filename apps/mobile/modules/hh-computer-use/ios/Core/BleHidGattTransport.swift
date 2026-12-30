import CoreBluetooth
import UIKit

final class BleHidGattTransport: NSObject, HardwareHidTransport, CBCentralManagerDelegate, CBPeripheralDelegate {
  private static let service = CBUUID(string: "28925565-c364-49c1-a3a0-78b6db73229e")
  private static let rx = CBUUID(string: "28925566-c364-49c1-a3a0-78b6db73229e")
  private static let tx = CBUUID(string: "28925567-c364-49c1-a3a0-78b6db73229e")
  private static let targetKey = "HhComputerUse.BLE.target"

  var onChange: (() -> Void)?
  private(set) var status = HidStatus()
  private var enabled = false
  private var central: CBCentralManager?
  private var candidates: [UUID: CBPeripheral] = [:]
  private var peripheral: CBPeripheral?
  private var exchange: HidExchange?
  private var channel: HidSecureChannel?
  private var handshakeDeadline: DispatchWorkItem?
  private var incoming = HidFragments()
  private var outgoing: [Data] = []
  private var commandCharacteristic: CBCharacteristic?
  private var statusCharacteristic: CBCharacteristic?
  private var scanDeadline: DispatchWorkItem?
  private var retry: DispatchWorkItem?
  private var retryDelay: TimeInterval = 1
  private var stopPending = false

  override init() {
    super.init()
    if let saved = UserDefaults.standard.dictionary(forKey: Self.targetKey),
       let id = saved["id"] as? String, UUID(uuidString: id) != nil {
      status.selectedId = id
      status.peripheralName = saved["name"] as? String
    }
  }

  func setEnabled(_ value: Bool) {
    guard enabled != value else { return }
    enabled = value
    if value {
      if status.selectedId != nil { activate() }
    } else {
      stopScanning()
      retry?.cancel()
      retry = nil
      candidates.removeAll()
      status.devices = []
      // Do not cancel the CoreBluetooth connection before the safety write completes.
      if exchange?.stopping != true { disconnect() }
    }
    onChange?()
  }

  func scan() {
    guard enabled, status.selectedId == nil else { return }
    status.scanning = true
    status.error = nil
    candidates.removeAll()
    status.devices = []
    activate()
    onChange?()
  }

  func select(_ identifier: String?) throws {
    guard enabled, exchange?.busy != true else { throw CaptureError.denied }
    var selected: [String: String]?
    if let identifier {
      guard let match = status.devices.first(where: { $0["id"] == identifier }) else {
        throw CaptureError.denied
      }
      selected = match
    }
    stopScanning()
    disconnect()
    stopPending = false
    retryDelay = 1
    status = HidStatus(selectedId: identifier, peripheralName: selected?["name"])
    UserDefaults.standard.set(selected, forKey: Self.targetKey)
    if selected != nil { activate() }
    candidates.removeAll()
    onChange?()
  }

  private func activate() {
    if let central {
      if central.state != .unknown { centralManagerDidUpdateState(central) }
    } else {
      central = CBCentralManager(delegate: self, queue: .main)
    }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard enabled else { return }
    guard central.state == .poweredOn else {
      if central.state != .unknown && central.state != .resetting {
        status.error = central.state == .unauthorized ? "bluetooth_denied" : "bluetooth_unavailable"
        stopScanning()
      }
      disconnect()
      onChange?()
      return
    }
    status.error = nil
    if status.selectedId != nil { connect() }
    else if status.scanning { discover(central) }
  }

  private func discover(_ central: CBCentralManager) {
    // iOS can already hold the HID link, in which case the C3 isn't advertising.
    for item in central.retrieveConnectedPeripherals(withServices: [Self.service]) {
      found(item, name: item.name)
    }
    for item in central.retrieveConnectedPeripherals(withServices: [CBUUID(string: "1812")])
      where item.name?.hasPrefix("HH-Touch-") == true {
      found(item, name: item.name)
    }
    // Foreground, user-initiated discovery also covers name-only advertisements.
    central.scanForPeripherals(withServices: nil)
    scanDeadline?.cancel()
    let deadline = DispatchWorkItem { [weak self] in
      self?.stopScanning()
      self?.onChange?()
    }
    scanDeadline = deadline
    DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: deadline)
    onChange?()
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                      advertisementData data: [String: Any], rssi RSSI: NSNumber) {
    let name = data[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name
    let services = data[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
    guard status.scanning, services.contains(Self.service) || name?.hasPrefix("HH-Touch-") == true
    else { return }
    found(peripheral, name: name)
  }

  private func found(_ item: CBPeripheral, name: String?) {
    guard candidates[item.identifier] == nil else { return }
    candidates[item.identifier] = item
    status.devices.append(["id": item.identifier.uuidString,
                           "name": name ?? "HH-Touch " + item.identifier.uuidString.prefix(4)])
    onChange?()
  }

  private func stopScanning() {
    scanDeadline?.cancel()
    scanDeadline = nil
    if central?.isScanning == true { central?.stopScan() }
    status.scanning = false
  }

  private func connect() {
    guard enabled, let central, central.state == .poweredOn, peripheral == nil,
          let saved = status.selectedId, let id = UUID(uuidString: saved) else { return }
    guard let target = candidates[id] ?? central.retrievePeripherals(withIdentifiers: [id]).first else {
      status.error = "device_not_found"
      onChange?()
      return
    }
    stopScanning()
    peripheral = target
    target.delegate = self
    // A pending CoreBluetooth connection waits for the remembered device without polling.
    central.connect(target)
    onChange?()
  }

  func centralManager(_ central: CBCentralManager, didConnect item: CBPeripheral) {
    guard enabled, item === peripheral else { return }
    stopScanning()
    item.discoverServices([Self.service])
  }

  func peripheral(_ item: CBPeripheral, didDiscoverServices error: Error?) {
    guard item === peripheral else { return }
    guard error == nil, let service = item.services?.first(where: { $0.uuid == Self.service })
    else { return lost("service_unavailable", stage: "discoverServices", cause: error) }
    item.discoverCharacteristics([Self.rx, Self.tx], for: service)
  }

  func peripheral(_ item: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    guard item === peripheral, service.uuid == Self.service else { return }
    guard error == nil, let tx = service.characteristics?.first(where: { $0.uuid == Self.tx }),
          tx.properties.contains(.notify) else {
      return lost("service_unavailable", stage: "discoverCharacteristics TX.notify", cause: error)
    }
    statusCharacteristic = tx
    item.setNotifyValue(true, for: tx)
  }

  func peripheral(_ item: CBPeripheral, didUpdateNotificationStateFor tx: CBCharacteristic, error: Error?) {
    guard item === peripheral, tx === statusCharacteristic else { return }
    guard error == nil, tx.isNotifying else {
      return lost("notification_failed", stage: "setNotifyValue TX", cause: error)
    }
    guard let rx = tx.service?.characteristics?.first(where: { $0.uuid == Self.rx }),
          rx.properties.contains(.write) else {
      return lost("service_unavailable", stage: "discoverCharacteristics RX.write")
    }
    guard channel == nil else { return }
    do {
      let session = try HidSecureChannel(binding: .load(item.identifier))
      channel = session
      commandCharacteristic = rx
      let deadline = DispatchWorkItem { [weak self, weak session] in
        guard let self, let session, self.channel === session, !session.confirmed else { return }
        self.lost("status_unavailable", stage: "GATT handshake timeout")
      }
      handshakeDeadline = deadline
      DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: deadline)
      try writeRecord(session.hello)
    } catch {
      lost("service_unavailable", stage: "GATT handshake")
    }
  }

  private func writeRecord(_ record: Data) throws {
    guard let item = peripheral, let rx = commandCharacteristic else { throw HidChannelError.invalid }
    // With-response may advertise long writes. Stay within a single ATT payload.
    let limit = min(item.maximumWriteValueLength(for: .withResponse),
                    item.maximumWriteValueLength(for: .withoutResponse))
    let idle = outgoing.isEmpty
    outgoing += try HidFragments.split(record, limit: limit)
    if idle, let fragment = outgoing.first { item.writeValue(fragment, for: rx, type: .withResponse) }
  }

  private func startExchange(_ item: CBPeripheral, _ session: HidSecureChannel) {
    handshakeDeadline?.cancel()
    handshakeDeadline = nil
    exchange = HidExchange(maxWriteLength: 244, copy: { text in
      UIPasteboard.general.setItems([["public.utf8-plain-text": text]],
                                    options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)])
    }) {
      [weak self] bytes in
      guard let self, self.channel === session else { return }
      do { try self.writeRecord(session.command(bytes)) }
      catch { self.lost("write_failed", stage: "GATT encryption") }
    }
    status.peripheralName = item.name ?? status.peripheralName
    item.readRSSI()
    if stopPending { emergencyStop() }
    else {
      send(HidCommand(.status), allowed: { true }) { [weak self] error in
        guard let self, let error, error != "interrupted", self.peripheral === item else { return }
        self.lost("status_unavailable", stage: "status \(error)")
      }
    }
  }

  func peripheral(_ item: CBPeripheral, didUpdateValueFor tx: CBCharacteristic, error: Error?) {
    guard item === peripheral, tx === statusCharacteristic, let channel else { return }
    guard error == nil, let fragment = tx.value
    else { return lost("invalid_status", stage: "didUpdateValue TX", cause: error) }
    let reply: HidReply
    do {
      guard let record = try incoming.append(fragment) else { return }
      if !channel.confirmed {
        try writeRecord(channel.confirm(record))
        return startExchange(item, channel)
      }
      guard let decoded = HidReply(try channel.status(record)), decoded.connected else {
        throw HidChannelError.invalid
      }
      reply = decoded
    } catch {
      return lost("invalid_status", stage: "GATT authentication")
    }
    retryDelay = 1
    status.connected = true
    status.secure = true
    status.touch = reply.touch
    status.keyboard = reply.keyboard
    status.estop = stopPending || reply.estop
    status.ready = reply.ready && !stopPending
    status.busy = reply.busy
    status.recordResult(reply.result == "ok" || reply.result == "started" ? nil : reply.result)
    exchange?.receive(reply)
    onChange?()
  }

  func peripheral(_ item: CBPeripheral, didWriteValueFor rx: CBCharacteristic, error: Error?) {
    guard item === peripheral, rx === commandCharacteristic, !outgoing.isEmpty else { return }
    if let error {
      return lost("write_failed", stage: "writeValue RX.withResponse", cause: error)
    }
    outgoing.removeFirst()
    if let next = outgoing.first { item.writeValue(next, for: rx, type: .withResponse) }
  }

  func peripheral(_ item: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {
    guard item === peripheral, error == nil, RSSI.intValue != 127 else { return }
    status.rssi = RSSI.intValue
    onChange?()
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral item: CBPeripheral, error: Error?) {
    if item === peripheral { lost("disconnected", stage: "didDisconnectPeripheral", cause: error) }
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect item: CBPeripheral, error: Error?) {
    if item === peripheral { lost("connection_failed", stage: "didFailToConnect", cause: error) }
  }

  private func disconnect() {
    handshakeDeadline?.cancel()
    handshakeDeadline = nil
    channel = nil
    commandCharacteristic = nil
    statusCharacteristic = nil
    incoming = HidFragments()
    outgoing.removeAll()
    retry?.cancel()
    retry = nil
    let old = peripheral
    peripheral = nil
    old?.delegate = nil
    if let old, central?.state == .poweredOn, old.state != .disconnected {
      central?.cancelPeripheralConnection(old)
    }
    let previous = exchange
    exchange = nil
    status.connected = false
    status.secure = false
    status.busy = false
    status.ready = false
    status.touch = false
    status.keyboard = false
    status.rssi = nil
    status.lastCommandLatencyMs = nil
    previous?.cancel("disconnected")
  }

  private func lost(_ error: String, stage: String, cause: Error? = nil) {
    disconnect()
    let failure = cause as NSError?
    let pairingRemoved = failure?.domain == CBErrorDomain &&
      failure?.code == CBError.peerRemovedPairingInformation.rawValue
    status.error = pairingRemoved ? "pairing_removed" : error
    status.errorDetail = failure.map { "\(stage) · \($0.domain) \($0.code) · \($0.localizedDescription)" } ?? stage
    onChange?()
    guard enabled, status.selectedId != nil, central?.state == .poweredOn else { return }
    let job = DispatchWorkItem { [weak self] in self?.connect() }
    retry = job
    DispatchQueue.main.asyncAfter(deadline: .now() + retryDelay, execute: job)
    retryDelay = min(60, retryDelay * 2)
  }

  func emergencyStop(completion: @escaping HidCompletion) {
    guard status.selectedId != nil else { return completion("no_device") }
    if exchange?.stopping == true { return completion("stop_pending") }
    status.estop = true
    status.ready = false
    stopPending = true
    send(HidCommand(.estop), allowed: { true }) { [weak self] error in
      guard let self else { return }
      if error == nil { self.stopPending = false }
      if !self.enabled { self.disconnect() }
      else if error == "timeout" { self.lost("stop_unconfirmed", stage: "estop timeout") }
      completion(error)
    }
    onChange?()
  }

  func send(_ command: HidCommand, allowed: @escaping () -> Bool, completion: @escaping HidCompletion) {
    guard let exchange else { return completion("disconnected") }
    switch command.kind {
    case .estop: break
    case .status: peripheral?.readRSSI()
    case .resume:
      guard !stopPending else { return completion("stop_pending") }
    default:
      guard status.connected, status.secure else { return completion("disconnected") }
      guard !status.estop else { return completion("locked") }
      // The executing bit is a snapshot, also set throughout a live contact.
      // HidExchange owns the write slot. The C3 checks actual contention and the
      // consumer subscription (which has no flag in the v1 notification).
      if command.kind != .consumer {
        let keys = [.paste, .ascii, .key].contains(command.kind)
        guard keys ? status.keyboard : status.touch else { return completion("not_ready") }
      }
    }
    let start = ProcessInfo.processInfo.systemUptime
    exchange.send(command, allowed: allowed) { [weak self] error in
      guard let self else { return completion("disconnected") }
      if self.exchange === exchange {
        self.status.lastCommandLatencyMs = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
        self.status.recordResult(error)
        if error == "timeout", command.kind != .estop, command.kind != .status {
          self.emergencyStop()
        }
        self.onChange?()
      }
      completion(error)
    }
  }
}
