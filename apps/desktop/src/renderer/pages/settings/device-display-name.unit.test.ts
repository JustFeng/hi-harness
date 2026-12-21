import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceDisplayName, deviceName, labeledDevices } from './device-display-name.js';

const phone = { platform: 'ios' as const, deviceName: 'iPhone19,2', deviceModel: 'iPhone19,2' };

test('shows one friendly model name for Apple hardware identifiers and generic names', () => {
  assert.equal(deviceName(phone), 'iPhone 18 Pro');
  assert.equal(deviceDisplayName(phone), 'iPhone 18 Pro');
  assert.equal(deviceDisplayName({ ...phone, deviceName: 'iPhone' }), 'iPhone 18 Pro');
  assert.equal(
    deviceDisplayName({ ...phone, deviceName: 'iPad', deviceModel: 'iPad14,6' }),
    'iPad Pro 12.9″ (M2)',
  );
  for (const deviceName of ['iPhone19,3', 'iPhone19,7']) {
    assert.equal(deviceDisplayName({ platform: 'ios', deviceName }), 'iPhone 18 Pro Max');
  }
});

test('keeps aliases, unknown identifiers and non-Apple platform names intact', () => {
  assert.equal(deviceDisplayName({ ...phone, alias: 'Work' }), 'Work · iPhone 18 Pro');
  assert.equal(
    deviceDisplayName({ ...phone, deviceName: 'iPhone99,1', deviceModel: 'iPhone99,1' }),
    'iPhone99,1',
  );
  assert.equal(deviceDisplayName({ ...phone, platform: 'web' }), 'iPhone19,2');
});

test('distinguishes matching iOS names without changing stored identifiers', () => {
  const first = { ...phone, deviceId: 'device-123456' };
  const second = { ...phone, deviceId: 'device-987654', deviceName: 'iPhone 18 Pro' };
  const web = {
    ...phone,
    deviceId: 'browser',
    platform: 'web' as const,
    deviceName: 'iPhone 18 Pro',
    deviceModel: '',
  };
  assert.deepEqual(
    labeledDevices([first, second, web]).map((row) => row.label),
    ['iPhone 18 Pro · 123456', 'iPhone 18 Pro · 987654', 'iPhone 18 Pro'],
  );
  assert.equal(first.deviceName, 'iPhone19,2');
});
