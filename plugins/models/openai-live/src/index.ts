import { registerVoiceConversation } from './speech-live.js';
import { registerMediaModelSettings, type PluginDefinition } from '@hi-harness/plugin-sdk';

export const livePlugin: PluginDefinition = {
  manifest: {
    id: 'openai-live',
    kind: 'extension',
    version: '1.0.0',
    contractVersion: 1,
    implementation: 'implemented',
    name: '实时语音对话',
    description: '通过电话按钮与 OpenAI 实时对话，确认任务后可边聊边查看主会话进度。',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Voice conversation',
          description:
            'Talk to OpenAI, confirm tasks and check main chat progress during the call.',
        },
      },
    },
    capabilities: ['http:register', 'storage:read', 'storage:write', 'secrets:manage'],
  },
  async create(api) {
    const settings = registerMediaModelSettings(api, /^gpt-live-1(?:\.1)?$/, 'live');
    registerVoiceConversation(api, settings);
  },
};
