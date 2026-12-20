import assert from 'node:assert/strict';
import test from 'node:test';
import type { SidechatSummary } from '@hi-harness/contracts';
import { inboxStatus, updateInbox } from './sidechat-inbox.js';

const row: SidechatSummary = {
  conversationId: 'worker',
  title: 'Worker',
  profileId: 'fixture',
  createdAt: '2026-01-01T00:00:00Z',
  archived: false,
  folderId: null,
  status: 'review',
};

test('read and settled results leave the inbox without hiding actionable states', () => {
  const running = updateInbox(new Map(), [{ ...row, status: 'running' }], undefined, 1);
  const returned = updateInbox(running, [row], undefined, 2);
  assert.equal(returned.get('worker')?.inboxReturnAt, 2);
  assert.equal(inboxStatus(row, false), 'review');
  assert.equal(inboxStatus(row, true), 'done');
  for (const result of [
    { ...row, status: 'done' as const },
    { ...row, autoSettled: true },
  ]) {
    assert.equal(inboxStatus(result, false), 'done');
    for (const prior of [running, returned]) {
      assert.equal(
        updateInbox(prior, [result], undefined, 3).get('worker')?.inboxReturnAt,
        undefined,
      );
    }
  }
  assert.equal(inboxStatus({ ...row, status: 'attention' }, true), 'attention');
  assert.equal(inboxStatus({ ...row, status: 'running' }, true), 'running');
});
