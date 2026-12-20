import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { act, createElement, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';

test('dictation only commits a reviewed draft and ignores previous sessions', async (t) => {
  const actions = new Map();
  const calls = [];
  const selections = [];
  const alerts = [];
  let listener,
    input,
    id,
    language = 'zh-CN';
  const speech = {
    addListener(name, callback) {
      assert.equal(name, 'onDictation');
      listener = callback;
      return {
        remove() {
          if (listener === callback) listener = undefined;
        },
      };
    },
    async start(token, locale) {
      id = token;
      calls.push(['start', locale]);
    },
    async finish(token) {
      calls.push(['finish', token]);
    },
    async cancel(token) {
      calls.push(['cancel', token]);
    },
  };
  const button = (props) => {
    const { accessibilityLabel: label, onPress, disabled, children } = props;
    if (label) actions.set(label, disabled ? undefined : onPress);
    return children ?? null;
  };
  globalThis.dictationHost = {
    speech,
    useLocale: () => ({ language, t: (key) => key }),
    Button: button,
    alert: (...args) => alerts.push(args),
    TextInput(props) {
      input = props;
      useImperativeHandle(
        props.ref,
        () => ({ setSelection: (start, end) => selections.push([start, end]) }),
        [],
      );
      return null;
    },
  };
  const mocks = {
    expo: `export const requireOptionalNativeModule=name=>name==='HhDictation'?globalThis.dictationHost.speech:null`,
    'react-native': `export const {TextInput,Button:Pressable}=globalThis.dictationHost,
      Platform={OS:'ios'}, Alert={alert:globalThis.dictationHost.alert},Linking={},StyleSheet={create:v=>v},
      Text=()=>null,Image=Text,ActivityIndicator=Text,View=({children})=>children,ScrollView=View;`,
    '../../ui': 'export const IconButton=globalThis.dictationHost.Button,MobileIcon=()=>null',
    '../../i18n/locale': 'export const {useLocale}=globalThis.dictationHost',
    '../../theme/theme':
      'export const useTheme=()=>({theme:{colors:{},spacing:{},typography:{},radius:{}}})',
  };
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (!context.parentURL?.includes('/mobile/dist/')) return next(id, context);
      if (mocks[id])
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mocks[id]) };
      return next(id.startsWith('.') && !id.endsWith('.js') ? id + '.js' : id, context);
    },
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { HTMLIFrameElement: class {}, document: {} };
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    delete globalThis.window;
    delete globalThis.dictationHost;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { Composer } = await import('../dist/features/chat/Composer.js');
  const changes = [],
    sends = [];
  // LiveChatScreen feeds the committed value back through its controlled input.
  const composer = (value, dictationScope) =>
    createElement(Composer, {
      value,
      dictationScope,
      assistantName: 'Demo',
      modelLabel: 'local',
      permission: 'auto',
      pendingAttachments: [{ kind: 'image', name: 'image.png', attachmentId: 'image' }],
      onChangeText: (next) => {
        changes.push(next);
        root.render(composer(next, dictationScope));
      },
      onSend: () => sends.push('send'),
      onSteer: () => sends.push('steer'),
      onStop: () => sends.push('stop'),
    });
  const render = (value, dictationScope = 'main') =>
    act(async () => {
      actions.clear();
      root.render(composer(value, dictationScope));
    });
  const press = (key) =>
    act(async () => {
      const click = actions.get('chat.' + key);
      assert.equal(typeof click, 'function', key);
      actions.clear();
      click();
    });
  const event = (kind, text = '', reason) => act(async () => listener({ id, kind, text, reason }));
  const original = '前文旧词后文';
  await render(original);
  input.onSelectionChange({ nativeEvent: { selection: { start: 2, end: 4 } } });
  await press('dictate');
  assert.deepEqual(calls[0], ['start', 'zh-CN']);
  assert.equal(input.editable, false);
  assert.equal(actions.has('chat.action.send'), false);
  await event('started');
  await event('partial', '新');
  assert.equal(input.value, '前文新后文');
  await event('partial', '新内容');
  assert.equal(input.value, '前文新内容后文');
  const stale = listener,
    first = id;
  await press('dictation.cancel');
  assert.equal(input.value, original);
  assert.deepEqual(selections.at(-1), [2, 4]);
  assert.equal(listener, undefined);
  assert.deepEqual(calls.at(-1), ['cancel', first]);
  await press('dictate');
  await event('started');
  await act(async () => stale({ id: first, kind: 'final', text: '迟到的回调' }));
  assert.equal(input.value, original);
  await event('partial', '第一');
  await event('segment', '第一段');
  await event('partial', '第二');
  await press('dictation.finish');
  assert.deepEqual(calls.at(-1), ['finish', id]);
  assert.deepEqual(changes, []);
  await event('final', '第二段');
  assert.deepEqual(changes, ['前文第一段第二段后文']);
  assert.equal(input.editable, true);
  assert.deepEqual(selections.at(-1), [8, 8]);
  assert.equal(input.value, '前文第一段第二段后文');
  language = 'en';
  await render('Hello');
  input.onSelectionChange({ nativeEvent: { selection: { start: 5, end: 5 } } });
  await press('dictate');
  assert.deepEqual(calls.at(-1), ['start', 'en-US']);
  await event('partial', 'world');
  await event('error', 'world', 'timeout');
  assert.equal(input.value, 'Hello world');
  assert.equal(changes.length, 1);
  await press('dictation.keep');
  assert.equal(changes.at(-1), 'Hello world');
  await render('Hello world');
  await press('dictate');
  await event('error', '', 'micDenied');
  assert.equal(alerts.at(-1)[1], 'chat.dictation.micDenied');
  assert.equal(alerts.at(-1)[2][1].text, 'chat.openSettings');
  await press('dictate');
  await event('started');
  await event('partial', 'unfinished');
  const oldListener = listener,
    oldID = id;
  await render('Other draft', 'side');
  await act(async () => oldListener({ id: oldID, kind: 'final', text: 'old' }));
  assert.equal(input.value, 'Other draft');
  assert.equal(listener, undefined);
  await press('dictate');
  await event('partial', 'ignored');
  await render('Externally changed draft', 'side');
  assert.equal(input.value, 'Externally changed draft');
  assert.equal(listener, undefined);
  await render('Covered', null);
  assert.equal(actions.has('chat.dictate'), false);
  assert.deepEqual(changes, ['前文第一段第二段后文', 'Hello world']);
  assert.deepEqual(sends, []);
});
