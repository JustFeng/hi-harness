import { mediaModelForm } from '@hi-harness/plugin-sdk/browser';
export const mount = mediaModelForm({
  kind: 'live',
  zh: [
    '实时语音对话',
    '单独配置 OpenAI API Key 和对话模型。启用后，从聊天输入框旁的电话按钮进入。',
  ],
  en: [
    'Voice conversation',
    'Configure a separate OpenAI API key and voice model. Use the phone button in chat to start a call.',
  ],
});
