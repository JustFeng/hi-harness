import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ChatSnapshot, ConversationRunSummary } from '@hi-harness/contracts';
import { microphoneError, startSpeechCapture } from './speech-capture.js';
import {
  appendCaptions,
  chooseWord,
  SpeechActivity,
  sampleRate,
  SpeechTurns,
  projectVoiceWork,
  isWorking,
  type VoiceWork,
  correctCaption,
  requestsHandoff,
  visibleContext,
  withHistory,
  type Caption,
} from '@hi-harness/client-sdk/live-voice';

test('the caller can pause and resume without playing the abandoned reply or its captions', () => {
  const turns = new SpeechTurns();
  const first: Caption = { role: 'user', text: '先看看' };
  const second: Caption = { role: 'user', text: '最后一页。' };
  const reply: Caption = { role: 'assistant', text: '好的。' };
  assert.deepEqual(turns.receive([first, reply], 'noise', 50), { captions: [], audio: [] });
  turns.callerSpeaking(100);
  assert.deepEqual(turns.receive([first, reply], 'too soon', 125), {
    captions: [first],
    audio: [],
  });
  assert.deepEqual(turns.receive([], '', 700), { captions: [], audio: [] });
  turns.callerSpeaking(710);
  assert.deepEqual(turns.receive([second], '', 760).captions, [second]);
  turns.receive([reply], 'answer', 900);
  assert.deepEqual(turns.receive([], '', 1610), { captions: [], audio: [] });
  assert.deepEqual(turns.receive([], 'end', 1710), { captions: [reply], audio: ['answer', 'end'] });
  assert.deepEqual(turns.receive([first], '', 6000), { captions: [], audio: [] });
  turns.reset();
  assert.equal(turns.heardCaller, false);
});

test('caption correction removes only the misheard exchange from subsequent context', () => {
  const lines = appendCaptions(
    [],
    [
      { role: 'user', text: '[breath]' },
      { role: 'user', text: '[clear th' },
      { role: 'user', text: 'roat [sigh一服骑车。' },
      { role: 'assistant', text: '你说的是衣服？' },
      { role: 'user', text: '只讨论构图。' },
    ],
  );
  assert.equal(lines[0]?.text, '一服骑车。');
  const corrected = correctCaption(lines, 0, '鹈鹕骑车。');
  assert.deepEqual(withHistory([], corrected), [{ role: 'user', text: '鹈鹕骑车。' }, lines[2]]);
  assert.deepEqual(correctCaption(lines, 0, ''), [lines[2]]);
  assert.equal(correctCaption(lines, 1, 'x'), lines);
});

test('spoken corrections take precedence over faulty recognition without rewriting visible history', () => {
  const prior: Caption[] = [
    { role: 'user', text: '讨论图片。' },
    { role: 'assistant', text: '好。' },
  ];
  const disputed: Caption[] = [
    { role: 'user', text: '画一服骑自行车。' },
    { role: 'assistant', text: '一服？' },
  ];
  const input = [...prior, ...disputed];
  const correction: Caption = { role: 'user', text: '不是一服，是鹈鹕。' };
  const rejection: Caption = { role: 'user', text: '我没说这句。' };
  assert.deepEqual(withHistory([], [...input, correction]), [
    ...prior,
    { role: 'user', text: '画鹈鹕骑自行车。' },
  ]);
  assert.deepEqual(withHistory([], [...input, rejection]), [...prior, rejection]);
  assert.deepEqual(withHistory([], input), [...prior, ...disputed]);
  assert.deepEqual(withHistory(input, [rejection]), [...input, rejection]);
});

test('both explicit handoff requests and narrated confirmation open a review, never a bare yes', () => {
  for (const text of [
    '请在弹窗里点确认。',
    '请点击确认',
    '我会弹出确认框',
    'Tap confirm in the popup.',
  ])
    assert.ok(requestsHandoff({ role: 'assistant', text }));
  for (const text of ['把我们讨论的内容发回主会话', '转到主聊天', 'Send that to main chat'])
    assert.ok(requestsHandoff({ role: 'user', text }));
  for (const text of [
    '先别发到主会话',
    '嗯',
    '确认',
    '我不想转到主会话',
    'Do not send to main chat',
  ])
    assert.equal(requestsHandoff({ role: 'user', text }), false);
});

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

test('a sound-alike is a manual choice and can only correct the latest matching user turn', () => {
  const lines: Caption[] = [
    { role: 'user', text: '醍醐灌顶' },
    { role: 'assistant', text: '是成语。' },
    { role: 'user', text: '画一只醍醐骑自行车' },
    { role: 'assistant', text: '是醍醐吗？' },
  ];
  const draft = {
    kind: 'task' as const,
    text: '画一只醍醐骑自行车',
    voice: { id: 'obsolete', state: 'ready' as const },
    wordCheck: { heard: '醍醐', alternative: '鹈鹕' },
  };
  const result = chooseWord(draft, lines, true);
  assert.deepEqual(result.proposal, { kind: 'task', text: '画一只鹈鹕骑自行车' });
  assert.deepEqual(result.lines, [
    ...lines.slice(0, 2),
    { role: 'user', text: result.proposal.text },
  ]);
  assert.deepEqual(chooseWord(draft, lines, false), {
    proposal: { kind: 'task', text: draft.text },
    lines,
  });
  assert.deepEqual(
    withHistory([], [...lines, { role: 'user', text: '我没说啊，是你识别错了' }]).slice(0, -1),
    lines.slice(0, 2),
  );
});
