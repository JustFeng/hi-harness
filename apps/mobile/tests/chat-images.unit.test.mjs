import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { act, Children, createElement, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import { chatInlineImagePath } from '@hi-harness/client-sdk';
import { createImageViewport } from '../dist/features/chat/image-viewport.js';

test('chat renders scoped images in order, loads visible ones and previews cached bytes', async (t) => {
  const viewport = createImageViewport();
  viewport.innerViewRef.current = {};
  const imageScope = { conversationId: 'chat', viewport };
  const path = chatInlineImagePath('chat', 'reply', 0);
  const calls = [];
  const transport = {
    async fetchBinaryBase64(url, { signal }) {
      calls.push({ url, signal });
      return { status: 200, headers: { 'content-type': 'image/png' }, bodyBase64: 'YWJj' };
    },
  };

  // Mount the chat, Markdown, viewport and SDK code with native host views represented in JS.
  const output = [];
  let image, press, dismiss, longPress, menu;
  let saveResult = 'saved';
  const saved = [],
    alerts = [],
    references = [];
  const photos = {
    async saveImage(data) {
      saved.push(data);
      return saveResult;
    },
  };
  globalThis.chatHost = {
    session: { transport, epoch: 1 },
    requireNativeModule(name) {
      assert.equal(name, 'HhPhotos');
      return photos;
    },
    alert(...args) {
      alerts.push(args);
    },
    ActionSheetIOS: {
      showActionSheetWithOptions({ options, cancelButtonIndex }, select) {
        menu = { options, cancelButtonIndex, select };
      },
    },
    View({ children, ref }) {
      useImperativeHandle(
        ref,
        () => ({
          measureLayout(_, report) {
            report(0, 800, 340, 208);
          },
        }),
        [],
      );
      if (ref) output.push('[frame]');
      return children;
    },
    Text({ children }) {
      output.push(
        Children.toArray(children)
          .map((child) => child.props?.children ?? child)
          .join(''),
      );
      return null;
    },
    Pressable({ children, onPress, onLongPress, accessibilityRole }) {
      if (accessibilityRole === 'imagebutton') {
        press = onPress;
        longPress = onLongPress;
      }
      return children;
    },
    Image(props) {
      image = props;
      return null;
    },
    Modal({ children, onRequestClose }) {
      dismiss = onRequestClose;
      return children;
    },
  };
  const mocks = {
    expo: 'export const {requireNativeModule}=globalThis.chatHost',
    'react-native': `export const {View,Text,Pressable,Image,Modal,ActionSheetIOS}=globalThis.chatHost,
      Platform={OS:'ios'},
      ScrollView=View,StyleSheet={create:v=>v},ActivityIndicator=()=>null,Linking={},Alert={alert:globalThis.chatHost.alert}`,
    'react-native-safe-area-context': 'export const SafeAreaProvider=({children})=>children',
    'expo-clipboard': 'export {}',
    'expo-file-system': `export const File = class {
      write(data,{encoding}) { if(encoding!=='base64')throw Error('expected original bytes');this.data=data;this.exists=true; }
      delete(){ this.exists=false; }
    }, Paths = {}`,
    'expo-sharing': 'export {}',
    '../../session/connection-manager': 'export const useConnection=()=>globalThis.chatHost',
    '../../ui': `export const AppBar=()=>null,IconButton=AppBar,Screen=({children})=>children,
      HaiAvatar=AppBar,MobileIcon=AppBar,StatusLabel=AppBar,AppBottomSheet=AppBar,
      Button=AppBar,TextField=AppBar`,
    './Icon': 'export const MobileIcon=()=>null',
  };
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      if (!ctx.parentURL?.includes('/mobile/dist/')) return next(id, ctx);
      const mock = id.endsWith('/theme/theme')
        ? 'export const useTheme=()=>({theme:{colors:{},typography:{},spacing:{}}})'
        : id.endsWith('/i18n/locale')
          ? 'export const useLocale=()=>({t:key=>key})'
          : mocks[id];
      if (mock)
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) };
      return next(id.startsWith('.') && !id.endsWith('.js') ? id + '.js' : id, ctx);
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
    delete globalThis.chatHost;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { AssistantMessage, StreamingAssistantBlock } = await import(
    '../dist/features/chat/MessageItem.js'
  );
  const { ImageReferenceContext } = await import('../dist/features/chat/ChatImage.js');
  const { imageBytes, withImageFile } = await import('../dist/features/chat/image-file.js');
  const render = (text, attachments = [], readOnly = false) =>
    act(async () =>
      root.render(
        createElement(
          ImageReferenceContext.Provider,
          { value: readOnly ? undefined : (item) => references.push(item) },
          createElement(AssistantMessage, {
            assistantName: 'Agent',
            imageScope,
            message: { id: 'reply', role: 'assistant', text, attachments },
          }),
        ),
      ),
    );
  const scroll = (top) => act(async () => viewport.scroll({ top, height: 400 }));

  await act(async () =>
    root.render(
      createElement(StreamingAssistantBlock, {
        assistantName: 'Agent',
        status: 'running',
        streamingText: '![pending](/Users/me/private',
      }),
    ),
  );
  assert.deepEqual(output, ['Agent', 'pending']);
  output.length = 0;
  await render(
    `Before\n![diagram](${path})\nAfter\n\n![web](https://example.org/image.png)\n\n\`\`\`\n![code](${path})\n\`\`\``,
    [{ attachmentId: 'document', kind: 'file', name: 'notes.pdf' }],
  );
  assert.deepEqual(output, [
    'Agent',
    'Before',
    '[frame]',
    'After',
    'web',
    'code',
    `![code](${path})`,
    'notes.pdf',
  ]);
  await scroll(0);
  assert.equal(calls.length, 0);
  await scroll(700);
  assert.equal(calls[0].url, path);
  assert.equal(image.source.uri, 'data:image/png;base64,YWJj');
  await act(async () => image.onLoad());
  await act(async () => longPress());
  assert.deepEqual(menu.options, [
    'chat.saveImage',
    'chat.referenceImage',
    'chat.artifactShare',
    'common.cancel',
  ]);
  await act(async () => menu.select(menu.cancelButtonIndex));
  assert.equal(saved.length, 0);
  await act(async () => menu.select(0));
  assert.deepEqual(saved, ['YWJj']);
  assert.deepEqual(alerts.pop(), ['chat.imageSaved']);
  await act(async () => menu.select(1));
  assert.deepEqual(references, [
    { sourceKey: path, label: 'diagram', uri: 'data:image/png;base64,YWJj' },
  ]);
  assert.deepEqual(imageBytes(references[0]), { filename: 'diagram.png', base64: 'YWJj' });
  assert.equal(imageBytes({ ...references[0], label: '../../图像.jpg' }).filename, '图像.png');
  assert.throws(() => imageBytes({ uri: 'file:///private/data', label: 'image' }));
  assert.throws(() => imageBytes({ uri: 'data:text/html;base64,YWJj', label: 'image' }));
  let temporary;
  await assert.rejects(
    withImageFile(references[0], async (file) => {
      temporary = file;
      assert.equal(file.data, 'YWJj');
      throw new Error('upload failed');
    }),
    /upload failed/,
  );
  assert.equal(temporary.exists, false);
  assert.equal(calls.length, 1);
  await act(async () => press());
  assert.ok(output.includes('chat.zoomIn'));
  assert.ok(output.includes('chat.referenceImage'));
  assert.equal(image.accessibilityLabel, 'diagram');
  assert.equal(image.source.uri, 'data:image/png;base64,YWJj');
  await act(async () => dismiss());
  await scroll(0);
  assert.equal(calls[0].signal.aborted, true);
  await scroll(700);
  assert.equal(calls.length, 1);

  const attachment = { attachmentId: 'example-image', kind: 'image', name: 'photo.png' };
  await render('attached', [attachment]);
  assert.ok(calls.at(-1).url.endsWith('/attachments/example-image/content'));
  await act(async () => longPress());
  saveResult = 'denied';
  await act(async () => menu.select(0));
  assert.equal(alerts[0][1], 'chat.imageSaveDenied');
  assert.equal(alerts[0][2][1].text, 'chat.openSettings');
  await act(async () => menu.select(1));
  assert.equal(references.at(-1).attachmentId, 'example-image');
  await render('attached', [attachment], true);
  await act(async () => longPress());
  assert.deepEqual(menu.options, ['chat.saveImage', 'chat.artifactShare', 'common.cancel']);
  await act(async () => press());
  assert.equal(image.accessibilityLabel, 'photo.png');
  await act(async () => dismiss());
  transport.fetchBinaryBase64 = async () => ({ status: 404, headers: {} });
  await render(`![missing](${chatInlineImagePath('chat', 'reply', 1)})`);
  assert.ok(output.includes('missing · chat.imageUnavailable'));
  assert.ok(output.includes('common.retry'));
});
