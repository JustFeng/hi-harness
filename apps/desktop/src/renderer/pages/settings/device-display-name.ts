import type { DeviceGrantView } from '@hi-harness/contracts';

// Hardware identifiers for iOS 15+ devices. Source: https://api.ipsw.me/v4/devices
// Region, storage and cellular variants share a display name.
const appleModels = new Map<string, string>();
function model(name: string, ...identifiers: string[]) {
  for (const id of identifiers) appleModels.set(id, name);
}

model('iPhone 6s', 'iPhone8,1');
model('iPhone 6s Plus', 'iPhone8,2');
model('iPhone SE', 'iPhone8,4');
model('iPhone 7', 'iPhone9,1', 'iPhone9,3');
model('iPhone 7 Plus', 'iPhone9,2', 'iPhone9,4');
model('iPhone 8', 'iPhone10,1', 'iPhone10,4');
model('iPhone 8 Plus', 'iPhone10,2', 'iPhone10,5');
model('iPhone X', 'iPhone10,3', 'iPhone10,6');
model('iPhone XS', 'iPhone11,2');
model('iPhone XS Max', 'iPhone11,4', 'iPhone11,6');
model('iPhone XR', 'iPhone11,8');
model('iPhone 11', 'iPhone12,1');
model('iPhone 11 Pro', 'iPhone12,3');
model('iPhone 11 Pro Max', 'iPhone12,5');
model('iPhone SE (2020)', 'iPhone12,8');
model('iPhone 12 mini', 'iPhone13,1');
model('iPhone 12', 'iPhone13,2');
model('iPhone 12 Pro', 'iPhone13,3');
model('iPhone 12 Pro Max', 'iPhone13,4');
model('iPhone 13 Pro', 'iPhone14,2');
model('iPhone 13 Pro Max', 'iPhone14,3');
model('iPhone 13 mini', 'iPhone14,4');
model('iPhone 13', 'iPhone14,5');
model('iPhone SE (2022)', 'iPhone14,6');
model('iPhone 14', 'iPhone14,7');
model('iPhone 14 Plus', 'iPhone14,8');
model('iPhone 14 Pro', 'iPhone15,2');
model('iPhone 14 Pro Max', 'iPhone15,3');
model('iPhone 15', 'iPhone15,4');
model('iPhone 15 Plus', 'iPhone15,5');
model('iPhone 15 Pro', 'iPhone16,1');
model('iPhone 15 Pro Max', 'iPhone16,2');
model('iPhone 16 Pro', 'iPhone17,1');
model('iPhone 16 Pro Max', 'iPhone17,2');
model('iPhone 16', 'iPhone17,3');
model('iPhone 16 Plus', 'iPhone17,4');
model('iPhone 16e', 'iPhone17,5');
model('iPhone 17 Pro', 'iPhone18,1');
model('iPhone 17 Pro Max', 'iPhone18,2');
model('iPhone 17', 'iPhone18,3');
model('iPhone Air', 'iPhone18,4');
model('iPhone 17e', 'iPhone18,5');
model('iPhone 18 Pro', 'iPhone19,2');
model('iPhone 18 Pro Max', 'iPhone19,3', 'iPhone19,7');
model('iPhone Duo', 'iPhone19,4');
model('iPod touch 7', 'iPod9,1');
model('iPad mini 4', 'iPad5,1', 'iPad5,2');
model('iPad Air 2', 'iPad5,3', 'iPad5,4');
model('iPad Pro 9.7″', 'iPad6,3', 'iPad6,4');
model('iPad Pro 12.9″ (2015)', 'iPad6,7', 'iPad6,8');
model('iPad 5', 'iPad6,11', 'iPad6,12');
model('iPad Pro 12.9″ (2017)', 'iPad7,1', 'iPad7,2');
model('iPad Pro 10.5″', 'iPad7,3', 'iPad7,4');
model('iPad 6', 'iPad7,5', 'iPad7,6');
model('iPad 7', 'iPad7,11', 'iPad7,12');
model('iPad Pro 11″ (2018)', 'iPad8,1', 'iPad8,2', 'iPad8,3', 'iPad8,4');
model('iPad Pro 12.9″ (2018)', 'iPad8,5', 'iPad8,6', 'iPad8,7', 'iPad8,8');
model('iPad Pro 11″ (2020)', 'iPad8,9', 'iPad8,10');
model('iPad Pro 12.9″ (2020)', 'iPad8,11', 'iPad8,12');
model('iPad mini 5', 'iPad11,1', 'iPad11,2');
model('iPad Air 3', 'iPad11,3', 'iPad11,4');
model('iPad 8', 'iPad11,6', 'iPad11,7');
model('iPad 9', 'iPad12,1', 'iPad12,2');
model('iPad Air 4', 'iPad13,1', 'iPad13,2');
model('iPad Pro 11″ (M1)', 'iPad13,4', 'iPad13,5', 'iPad13,6', 'iPad13,7');
model('iPad Pro 12.9″ (M1)', 'iPad13,8', 'iPad13,9', 'iPad13,10', 'iPad13,11');
model('iPad Air 5', 'iPad13,16', 'iPad13,17');
model('iPad 10', 'iPad13,18', 'iPad13,19');
model('iPad mini 6', 'iPad14,1', 'iPad14,2');
model('iPad Pro 11″ (M2)', 'iPad14,3', 'iPad14,4');
model('iPad Pro 12.9″ (M2)', 'iPad14,5', 'iPad14,6');
model('iPad Air 11″ (M2)', 'iPad14,8', 'iPad14,9');
model('iPad Air 13″ (M2)', 'iPad14,10', 'iPad14,11');
model('iPad Air 11″ (M3)', 'iPad15,3', 'iPad15,4');
model('iPad Air 13″ (M3)', 'iPad15,5', 'iPad15,6');
model('iPad (A16)', 'iPad15,7', 'iPad15,8');
model('iPad mini (A17 Pro)', 'iPad16,1', 'iPad16,2');
model('iPad Pro 11″ (M4)', 'iPad16,3', 'iPad16,4');
model('iPad Pro 13″ (M4)', 'iPad16,5', 'iPad16,6');
model('iPad Air 11″ (M4)', 'iPad16,8', 'iPad16,9');
model('iPad Air 13″ (M4)', 'iPad16,10', 'iPad16,11');
model('iPad Pro 11″ (M5)', 'iPad17,1', 'iPad17,2');
model('iPad Pro 13″ (M5)', 'iPad17,3', 'iPad17,4');
model('iPad mini (A20 Pro)', 'iPad19,1', 'iPad19,2');

type DeviceLabel = Pick<DeviceGrantView, 'alias' | 'deviceName' | 'platform' | 'deviceModel'>;

export function deviceName(device: DeviceLabel) {
  return (
    device.alias ||
    (device.platform === 'ios' && appleModels.get(device.deviceName)) ||
    device.deviceName
  );
}

export function deviceDisplayName(device: DeviceLabel) {
  const name = deviceName(device);
  const { deviceModel, alias, platform } = device;
  if (!deviceModel) return name;
  const model = (platform === 'ios' && appleModels.get(deviceModel)) || deviceModel;
  if (name === model) return name;
  if (platform === 'ios' && !alias && (name === 'iPhone' || name === 'iPad')) return model;
  return name + ' · ' + model;
}

// The same model can appear more than once, even with different hardware IDs.
export function labeledDevices<T extends DeviceLabel & { deviceId: string }>(devices: T[]) {
  const counts = new Map<string, number>();
  const rows = devices.map((device) => {
    const label = deviceDisplayName(device);
    if (device.platform === 'ios') counts.set(label, (counts.get(label) ?? 0) + 1);
    return { device, label };
  });
  for (const row of rows) {
    if (row.device.platform === 'ios' && (counts.get(row.label) ?? 0) > 1)
      row.label += ' · ' + row.device.deviceId.slice(-6);
  }
  return rows;
}
