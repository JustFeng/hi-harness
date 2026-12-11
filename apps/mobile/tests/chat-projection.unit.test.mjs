import test from 'node:test';
import assert from 'node:assert/strict';
import {
  derivePendingApprovals,
  deriveRunSteps,
  deriveStreamingText,
  formatRuntimeApproval,
  mergeEarlierMessages,
  visibleChatMessages,
} from '../dist/features/chat/chat-projection.js';

test('derivePendingApprovals tracks unresolved approval_required events for active run only', () => {
  const snapshot = {
    conversationId: 'c1',
    profileId: 'codex',
    kind: 'codex',
    nativeSessionId: 's1',
    messages: [],
    status: 'awaiting_approval',
    runId: 'run-2',
    canSend: false,
    events: [
      {
        runId: 'run-1',
        event: {
          nativeRunId: null,
          sequence: 1,
          type: 'approval_required',
          approvalRef: 'old-ref',
          request: {
            id: 'old-ref',
            source: 'native',
            scope: 'run',
            continuation: 'same-run',
            kind: 'command',
            details: { command: 'echo old' },
          },
        },
      },
      {
        runId: 'run-2',
        event: {
          nativeRunId: null,
          sequence: 2,
          type: 'approval_required',
          approvalRef: 'a1',
          request: {
            id: 'a1',
            source: 'native',
            scope: 'session',
            continuation: 'same-run',
            kind: 'file-change',
            details: { files: ['README.md'], directory: '/repo' },
          },
        },
      },
      {
        runId: 'run-2',
        event: {
          nativeRunId: null,
          sequence: 3,
          type: 'approval_required',
          approvalRef: 'a2',
          request: {
            id: 'a2',
            source: 'tool',
            scope: 'run',
            continuation: 'same-run',
            kind: 'command',
            details: { command: 'pnpm test' },
          },
        },
      },
      {
        runId: 'run-2',
        event: {
          nativeRunId: null,
          sequence: 4,
          type: 'approval_resolved',
          approvalRef: 'a1',
          decision: 'allow',
        },
      },
    ],
  };

  const pending = derivePendingApprovals(snapshot);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, 'a2');
  const formatted = formatRuntimeApproval(pending[0]);
  assert.equal(formatted.command, 'pnpm test');
  assert.equal(formatted.canAllowAlways, false);
});

test('deriveStreamingText handles append and replace modes in item order', () => {
  const snapshot = {
    conversationId: 'c1',
    profileId: 'codex',
    kind: 'codex',
    nativeSessionId: 's1',
    messages: [],
    status: 'running',
    runId: 'run-9',
    canSend: false,
    events: [
      {
        runId: 'run-9',
        event: {
          nativeRunId: null,
          sequence: 1,
          type: 'text',
          itemId: 'i1',
          mode: 'append',
          text: 'Hello ',
        },
      },
      {
        runId: 'run-9',
        event: {
          nativeRunId: null,
          sequence: 2,
          type: 'text',
          itemId: 'i1',
          mode: 'append',
          text: 'world',
        },
      },
      {
        runId: 'run-9',
        event: {
          nativeRunId: null,
          sequence: 3,
          type: 'text',
          itemId: 'i2',
          mode: 'replace',
          text: '!',
        },
      },
    ],
  };
  assert.equal(deriveStreamingText(snapshot), 'Hello world!');
});

test('visibleChatMessages filters internal event/session triggers and mergeEarlierMessages deduplicates', () => {
  const visible = visibleChatMessages({
    messages: [
      { id: 'm1', role: 'user', text: 'Hi', createdAt: '2026-01-01T00:00:00Z' },
      {
        id: 'm2',
        role: 'user',
        origin: 'event',
        text: 'trigger',
        createdAt: '2026-01-01T00:00:01Z',
      },
      { id: 'm3', role: 'assistant', text: 'Hello!', createdAt: '2026-01-01T00:00:02Z' },
    ],
  });
  assert.deepEqual(
    visible.map((m) => m.id),
    ['m1', 'm3'],
  );

  const merged = mergeEarlierMessages(
    [
      { id: 'm0', role: 'user', text: 'Older', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm1', role: 'user', text: 'Hi', createdAt: '2026-01-01T00:00:01Z' },
    ],
    visible,
  );
  assert.deepEqual(
    merged.map((m) => m.id),
    ['m0', 'm1', 'm3'],
  );

  const steps = deriveRunSteps(
    {
      runId: 'r1',
      events: [
        { runId: 'r1', event: { nativeRunId: null, sequence: 1, type: 'started' } },
        {
          runId: 'r1',
          event: {
            nativeRunId: null,
            sequence: 2,
            type: 'tool_started',
            callId: 'c1',
            name: 'read_file',
            input: '{"path":"a.ts"}',
          },
        },
        {
          runId: 'r1',
          event: {
            nativeRunId: null,
            sequence: 3,
            type: 'tool_completed',
            callId: 'c1',
            name: 'read_file',
            failed: false,
            output: 'ok',
          },
        },
        {
          runId: 'r1',
          event: { nativeRunId: null, sequence: 4, type: 'terminal', state: 'succeeded' },
        },
      ],
    },
    null,
    'r1',
  );
  assert.equal(steps.length, 3);
  assert.equal(steps[1].status, 'done');
  assert.equal(steps[1].output, 'ok');
});
