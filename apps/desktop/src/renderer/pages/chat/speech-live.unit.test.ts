import assert from 'node:assert/strict';
import test from 'node:test';
import { projectVoiceWork, isWorking, type VoiceWork } from './speech-work.js';
import type { ChatMessage, ChatSnapshot, ConversationRunSummary } from '@hi-harness/contracts';
import { SpeechActivity, sampleRate } from './speech-activity.js';
import { microphoneError, startSpeechCapture } from './speech-capture.js';
import { appendCaptions, visibleContext, withHistory, type Caption } from './speech-discussion.js';

test('a local microphone check cannot take over a call, and silence is not permission denial', async (t) => {
  const messages: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const bridge = {
    async postMessage({ method }: { method: string }) {
      messages.push(method);
      if (method === 'speechCaptureRead') return { audio: 'AAAAAA==' };
    },
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { webkit: { messageHandlers: { hh: bridge } } },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const open = () => startSpeechCapture(sampleRate, new AbortController().signal, true);
  const call = await open();
  await assert.rejects(open(), (error) => microphoneError(error) === 'desktop.live.microphoneBusy');
  assert.deepEqual(await call.read(), new Uint8Array(4));
  call.close();
  const check = await open();
  check.close();
  assert.deepEqual(messages, [
    'speechCaptureStart',
    'speechCaptureRead',
    'speechCaptureStop',
    'speechCaptureStart',
    'speechCaptureStop',
  ]);
  assert.equal(
    microphoneError(new Error('microphone_permission_denied')),
    'desktop.live.microphoneDenied',
  );
  assert.equal(
    microphoneError(new DOMException('', 'NotAllowedError')),
    'desktop.live.microphoneDenied',
  );
  assert.equal(
    microphoneError(new Error('microphone_unavailable')),
    'desktop.live.microphoneFailed',
  );
});

test('standby waits for mutual silence even on long calls, then wakes on sustained local speech', () => {
  const activity = new SpeechActivity();
  activity.wake(0);
  for (let time = 20000; time <= 360000; time += 20000) {
    const source = time % 60000;
    assert.equal(activity.next(source === 0, source === 20000, source === 40000, time), 'wait');
  }
  assert.equal(activity.next(false, false, false, 389999), 'wait');
  assert.equal(activity.next(false, false, false, 390000), 'sleep');
  activity.sleep(390000);
  const samples = new Int16Array(sampleRate / 50);
  samples[12] = 28000;
  assert.equal(activity.detect(new Uint8Array(samples.buffer)).speaking, false);
  samples.fill(0);
  assert.deepEqual(activity.detect(new Uint8Array(samples.buffer)), { speaking: false, level: 0 });
  for (let i = 0; i < samples.length; i++) samples[i] = 5000 * Math.sin(i * 0.13);
  const tone = new Uint8Array(samples.buffer);
  assert.equal(activity.detect(tone).speaking, false);
  assert.equal(activity.detect(tone).speaking, false);
  const detected = activity.detect(tone);
  assert.ok(detected.level > 0);
  assert.equal(activity.next(detected.speaking, false, false, 390500), 'wake');
  activity.wake(390500);
  assert.equal(activity.next(false, false, false, 391000), 'wait');
  activity.sleep(420500);
  assert.equal(activity.next(false, false, false, 540499), 'wait');
  assert.equal(activity.next(false, false, false, 540500), 'stop');
});

test('voice history merges partial captions and limits provider context without dropping local text', () => {
  const lines: Caption[] = [{ role: 'user', text: '第一句' }];
  const merged = appendCaptions(lines, [
    { role: 'user', text: '。' },
    { role: 'assistant', text: '收到' },
  ]);
  assert.equal(lines[0]?.text, '第一句');
  assert.equal(merged[0]?.text, '第一句。');
  const base: ChatMessage = {
    role: 'user',
    id: '1',
    text: '可见消息',
    createdAt: new Date().toISOString(),
  };
  const context = visibleContext([
    { ...base, origin: 'event' },
    { ...base, origin: 'session' },
    { ...base, extension: { pluginId: 'mock', data: null } },
    base,
  ]);
  assert.deepEqual(context, [{ role: 'user', text: base.text }]);
  assert.deepEqual(withHistory([], merged), merged);
  const many: Caption[] = Array.from({ length: 320 }, () => ({
    role: 'user',
    text: 'a'.repeat(220),
  }));
  const bounded = withHistory(context, [...many, ...merged]);
  assert.deepEqual(bounded[0], context[0]);
  assert.deepEqual(bounded.slice(-2), merged);
  assert.equal(
    bounded.reduce((sum, m) => sum + m.text.length, 0),
    32000,
  );
  assert.ok(bounded.length <= 256);
  assert.equal(many.length, 320);
});

test('the microphone filter masks transient noise, keeps the start of speech and resets on mute', () => {
  const activity = new SpeechActivity();
  const tone = new Int16Array(sampleRate / 50);
  for (let i = 0; i < tone.length; i++) tone[i] = Math.round(5800 * Math.sin(i * 0.13));
  const voice = new Uint8Array(tone.buffer);
  const quiet = new Uint8Array(voice.length);
  const click = voice.slice();
  click.fill(0, 48);
  const noise = Int16Array.from(tone, (_, i) => (i % 2 ? 3500 : -3500));
  for (const chunk of [
    click,
    quiet,
    new Uint8Array(noise.buffer),
    quiet,
    quiet,
    quiet,
    quiet,
    quiet,
  ]) {
    assert.deepEqual(activity.filter(chunk).bytes, quiet);
  }
  for (let i = 0; i < 4; i++) activity.filter(voice);
  assert.deepEqual(activity.filter(voice).bytes, voice);
  activity.resetInput();
  for (let i = 0; i < 8; i++) assert.deepEqual(activity.filter(quiet).bytes, quiet);
  for (let i = 0; i < 5; i++) activity.filter(voice);
  for (let i = 0; i < 20; i++) activity.filter(quiet);
  for (let i = 0; i < 6; i++)
    assert.deepEqual(activity.filter(i === 0 ? click : quiet).bytes, quiet);
});

test('voice progress follows the confirmed receipt even if other turns become current', () => {
  const work: VoiceWork = {
    conversationId: 'main',
    messageId: 'confirmed',
    text: 'Read only',
    progress: { status: 'submitted', toolCalls: 0 },
  };
  const snapshot: ChatSnapshot = {
    conversationId: 'main',
    profileId: 'codex',
    kind: 'codex',
    nativeSessionId: 'fixture',
    messages: [],
    events: [],
    canSend: true,
    turnMessageId: 'another',
    status: 'succeeded',
  };
  assert.equal(projectVoiceWork(work, snapshot), work);
  assert.equal(
    projectVoiceWork(work, { ...snapshot, conversationId: 'other', turnMessageId: 'confirmed' }),
    work,
  );
  const queued = projectVoiceWork(work, {
    ...snapshot,
    turnMessageId: 'confirmed',
    status: 'queued',
  });
  assert.equal(queued.progress.status, 'queued');
  const run: ConversationRunSummary = {
    runId: 'work',
    sessionId: 's',
    trigger: { kind: 'human', messageId: 'confirmed' },
    status: 'running',
    startedAt: '2026-01-01T00:00:00Z',
    toolCalls: 2,
    failedToolCalls: 0,
  };
  const running = projectVoiceWork(queued, { ...snapshot, runs: [run] });
  assert.deepEqual(running.progress, { status: 'running', toolCalls: 2 });
  const approval = projectVoiceWork(running, {
    ...snapshot,
    runs: [{ ...run, status: 'awaiting_approval' }],
  });
  assert.equal(approval.progress.status, 'awaiting_approval');
  assert.equal(isWorking(approval.progress), true);
  for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
    const done = projectVoiceWork(approval, { ...snapshot, runs: [{ ...run, status }] });
    assert.equal(done.progress.status, status);
    assert.equal(isWorking(done.progress), false);
    assert.equal(projectVoiceWork(done, { ...snapshot, runs: [run] }), done);
  }
});
