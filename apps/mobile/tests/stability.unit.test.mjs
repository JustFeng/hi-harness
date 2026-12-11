import assert from 'node:assert/strict';
import test from 'node:test';
import { MobileAppStateStore } from '../dist/state/app-state.js';

function makeProfile(runtimeId, accountId, agentId = 'agent-1') {
  return {
    profileId: `${runtimeId}:${accountId}`,
    runtimeId,
    hostName: `Host ${runtimeId}`,
    endpoint: `https://${runtimeId}.example.com:7443`,
    trustMode: 'pin',
    tlsFingerprintSha256: 'fp-' + runtimeId,
    accountId,
    accountEmail: `${accountId}@example.com`,
    deviceId: `dev-${accountId}`,
    lastAgentId: agentId,
  };
}

test('MobileAppStateStore enforces multi-runtime and multi-account isolation across switches and targeted wipes', () => {
  const store = new MobileAppStateStore();

  // Runtime A / Alice / agent-1
  const s1 = store.activateScope(makeProfile('rt-a', 'alice', 'agent-1'), 'agent-1');
  store.setDraft('main', 'Alice draft on rt-a agent-1');
  store.saveCachedConversation(s1.epoch, {
    conversationId: 'conv-a1',
    updatedAt: '2026-12-12T00:00:00.000Z',
    title: 'Main chat',
    messageCount: 5,
  });
  store.recordFailedSend(s1.epoch, {
    clientMessageId: 'msg-a1',
    conversationId: 'main',
    text: 'Retry me',
    failedAt: '2026-12-12T00:00:00.000Z',
    errorMessage: 'timeout',
  });

  // Switch agent on same runtime + account
  const s2Epoch = store.switchAgent('agent-2');
  assert.equal(store.getDraft('main'), '');
  assert.equal(store.getCachedConversation('conv-a1'), undefined);
  assert.equal(store.getFailedSends('main').length, 0);
  store.setDraft('main', 'Alice draft on rt-a agent-2');

  // Switch to Runtime B / Alice / agent-1
  const s3 = store.activateScope(makeProfile('rt-b', 'alice', 'agent-1'), 'agent-1');
  assert.equal(store.getDraft('main'), '');
  assert.equal(store.getCachedConversation('conv-a1'), undefined);
  assert.equal(
    store.saveCachedConversation(s2Epoch, {
      conversationId: 'conv-stale',
      updatedAt: '2026-12-12T00:01:00.000Z',
      title: 'Stale',
      messageCount: 1,
    }),
    false,
  );
  store.setDraft('main', 'Runtime B preserved draft');
  assert.ok(s3.epoch > s2Epoch);

  // Clear Runtime A / Alice: wipes both agents on Runtime A without affecting Runtime B
  store.clearAccountSession('rt-a', 'alice', { keepProfileForRelogin: true });

  store.activateScope(makeProfile('rt-a', 'alice', 'agent-1'), 'agent-1');
  assert.equal(store.getDraft('main'), '');
  assert.equal(store.getCachedConversation('conv-a1'), undefined);
  assert.equal(store.getFailedSends('main').length, 0);

  store.activateScope(makeProfile('rt-a', 'alice', 'agent-2'), 'agent-2');
  assert.equal(store.getDraft('main'), '');

  // Runtime B remains untouched
  store.activateScope(makeProfile('rt-b', 'alice', 'agent-1'), 'agent-1');
  assert.equal(store.getDraft('main'), 'Runtime B preserved draft');
});
