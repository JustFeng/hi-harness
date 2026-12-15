import { randomUUID } from 'node:crypto';
import { chatInlineImagePath } from '@hi-harness/contracts/chat-attachment';
import { notices } from './notices.mjs';

export const profile = { profileId: 'demo', kind: 'demo', availability: 'ready' };

export function createChat(language, agent) {
  const cn = language === 'cn';
  const conversationId = randomUUID();
  const { accountId, agentId, createdAt } = agent;
  const main = {
    accountId,
    agentId,
    conversationId,
    purpose: 'main',
    title: 'hi harness Demo',
    createdAt,
  };
  const imagePath = chatInlineImagePath(conversationId, 'welcome', 0);
  const welcome = [
    cn ? '## 欢迎使用 hi harness' : '## Welcome to hi harness',
    '![hi harness](' + imagePath + ')',
    cn
      ? '在手机上继续电脑里的对话。点开上图查看大图，或发条消息试试。'
      : 'Continue a desktop chat on your phone. Tap the logo to enlarge it or send a message.',
    ...notices[language],
  ].join('\n\n');
  const messages = [
    {
      id: 'intro',
      role: 'user',
      text: cn ? '能介绍一下 hi harness 吗？' : 'What can I do with hi harness?',
      createdAt,
    },
    { id: 'welcome', role: 'assistant', text: welcome, createdAt },
  ];
  const snapshot = {
    ...main,
    profileId: profile.profileId,
    kind: profile.kind,
    nativeSessionId: conversationId,
    messages,
    events: [],
    status: 'idle',
    canSend: true,
    cursor: '1',
  };
  return {
    main,
    imagePath,
    snapshot,
    // The app caches snapshots. Acknowledge the send without echoing the user's text
    // or mutating the fixed conversation that a later GET will return.
    acknowledge(clientMessageId) {
      const createdAt = new Date().toISOString();
      return {
        ...snapshot,
        messages: [
          ...messages,
          {
            id: 'sent-' + clientMessageId,
            role: 'user',
            text: cn ? '消息已发送' : 'Message sent',
            clientMessageId,
            createdAt,
          },
          {
            id: 'ack-' + clientMessageId,
            role: 'assistant',
            text: cn ? '收到。' : 'OK.',
            createdAt,
          },
        ],
      };
    },
  };
}
