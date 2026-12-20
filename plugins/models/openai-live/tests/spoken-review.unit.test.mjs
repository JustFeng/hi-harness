import assert from 'node:assert/strict';
import test from 'node:test';
import { SpokenReview } from '../dist/spoken-review.js';

const silent = { playing: false, speaking: false };
const task = '检查项目，只列出问题。';
function offer(text = task, category = 'inspect', request = text) {
  const review = new SpokenReview();
  review.sample(silent);
  review.transcript('user', request);
  const instruction = review.offer(text, category);
  return { review, instruction };
}

function ready(text = task, category = 'inspect') {
  const { review, instruction } = offer(text, category);
  const first = review.sample(silent);
  assert.equal(first.state, 'reading');
  const ack = { ...silent, reviewId: first.id };
  review.transcript('assistant', instruction.readback.slice(0, 3));
  assert.equal(review.sample({ ...ack, playing: true }).state, 'reading');
  review.transcript('assistant', instruction.readback.slice(3));
  assert.equal(review.sample({ ...ack, playing: true }).state, 'reading');
  assert.equal(review.sample(ack).state, 'ready');
  return { review, ack };
}

test('spoken confirmation is opt-in and sensitive or uncertain requests stay click-only', () => {
  const disabled = new SpokenReview();
  disabled.transcript('user', task);
  assert.equal(disabled.offer(task, 'inspect'), undefined);
  for (const text of [
    '修改代码并删除旧文件',
    '修改完成后发给同事',
    '调整按钮再上线',
    '检查后发布版本',
    '检查一下，推送到远程',
    'Create a task to send a message',
    'Edit and deploy the project',
    '把这个弄一下',
  ]) {
    for (const category of ['inspect', 'local_edit', 'create_task']) {
      assert.equal(offer(text, category).instruction, undefined, text);
      assert.equal(offer(task, 'inspect', text).instruction, undefined, text);
    }
  }
  assert.equal(offer(task, 'manual').instruction, undefined);
  assert.equal(offer(task, 'inspect', '').instruction, undefined);
  assert.equal(offer('修改代码', 'local_edit', '检查项目，不要修改代码').instruction, undefined);
  const { review } = offer();
  assert.equal(review.offer(task, 'inspect'), undefined);
});

test('the spoken reply must follow actual playback of the current task, a new microphone turn, and a pause', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  for (const [text, kind, reply] of [
    [task, 'inspect', '嗯，开始吧。'],
    [task, 'inspect', '确认。'],
    ['修改按钮的颜色。', 'local_edit', '确认执行。'],
    ['Create a task to review the layout.', 'create_task', 'Go ahead.'],
  ]) {
    const { review, ack } = ready(text, kind);
    review.sample({ ...ack, speaking: true });
    review.transcript('user', reply.slice(0, 1));
    review.transcript('user', reply.slice(1));
    t.mock.timers.tick(1199);
    assert.equal(review.sample(ack).state, 'ready');
    t.mock.timers.tick(1);
    assert.deepEqual(review.sample(ack), { id: ack.reviewId, state: 'confirm' });
    assert.equal(review.sample(ack), undefined);
  }
});

test('interjections, questions, delayed corrections and cancellation never dispatch', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  for (const reply of [
    '嗯',
    '好',
    '可以',
    '开始吧？',
    '确认？',
    '确认一下我说的是什么',
    '不确认执行',
    '确认执行，但只需要列个计划',
    'okay',
    'cancel',
    '取消',
  ]) {
    const { review, ack } = ready();
    review.sample({ ...ack, speaking: true });
    review.transcript('user', reply.slice(0, 4));
    t.mock.timers.tick(800);
    review.transcript('user', reply.slice(4));
    t.mock.timers.tick(1250);
    assert.equal(
      review.sample(ack).state,
      ['cancel', '取消'].includes(reply) ? 'cancel' : 'manual',
      reply,
    );
  }
});
test('editing, disabling, timeouts, overlapping audio or missing microphone evidence invalidate the challenge', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const overlapping = ready();
  overlapping.review.sample({ ...overlapping.ack, speaking: true });
  overlapping.review.transcript('user', '确认执行');
  assert.equal(
    overlapping.review.sample({ ...overlapping.ack, speaking: true, playing: true }).state,
    'manual',
  );
  t.mock.timers.tick(1500);
  assert.equal(overlapping.review.sample(overlapping.ack), undefined);
  for (const reason of ['changed', 'disabled', 'expired', 'hallucinated']) {
    const { review, ack } = ready();
    if (reason !== 'hallucinated') review.sample({ ...ack, speaking: true });
    review.transcript('user', '确认执行');
    t.mock.timers.tick(reason === 'expired' ? 12001 : 1400);
    const input = reason === 'disabled' ? undefined : reason === 'changed' ? silent : ack;
    assert.equal(review.sample(input).state, 'manual', reason);
    assert.equal(review.sample(ack), undefined);
  }
});
test('different, premature or inaudible readback cannot authorize a task', () => {
  for (const [phrase, playing] of [
    ['不要' + task + '现在开始吗？', true],
    ['去检查另一个项目，现在开始吗？', true],
    [task + '现在开始吗？', false],
  ]) {
    const { review } = offer();
    const ack = { ...silent, reviewId: review.sample(silent).id };
    review.transcript('assistant', phrase);
    review.sample({ ...ack, playing });
    assert.equal(review.sample(ack).state, 'reading');
    review.transcript('user', '确认执行');
    assert.equal(review.sample(ack).state, 'manual');
  }
});
