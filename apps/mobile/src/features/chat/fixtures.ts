import type { MobileLanguage } from '../../i18n/locale';

export type PermissionMode = 'ask' | 'auto' | 'full';
export type ChatDemoMode = 'default' | 'running' | 'approval';

export interface RunStepItem {
  readonly id: string;
  readonly label: string;
  readonly time: string;
  readonly completed?: boolean;
  readonly details?: readonly { readonly key: string; readonly value: string }[];
}

export interface AssistantBlock {
  readonly kind: 'heading' | 'paragraph' | 'callout';
  readonly text?: string;
  readonly segments?: readonly { readonly text: string; readonly bold?: boolean }[];
  readonly time?: string;
  readonly cadence?: string;
  readonly note?: string;
}

export interface ChatDisplayMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly timestamp: string;
  readonly dateLabel?: string;
  readonly text: string;
  readonly collapsible?: boolean;
  readonly blocks?: readonly AssistantBlock[];
  readonly runTitle?: string;
  readonly runDuration?: string;
  readonly steps?: readonly RunStepItem[];
}

export interface PendingApprovalItem {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly reason: string;
  readonly filePath: string;
  readonly directory: string;
}

export interface DrawerChatItem {
  readonly id: string;
  readonly title: string;
  readonly isFolder?: boolean;
}

export interface LocalizedChatFixtures {
  readonly earlierMessages: readonly ChatDisplayMessage[];
  readonly initialMessages: readonly ChatDisplayMessage[];
  readonly runningUserMessage: ChatDisplayMessage;
  readonly runningActivity: string;
  readonly approvalUserMessage: ChatDisplayMessage;
  readonly pendingApproval: PendingApprovalItem;
  readonly goalChats: readonly DrawerChatItem[];
  readonly sideChats: readonly DrawerChatItem[];
  readonly referenceableChats: readonly DrawerChatItem[];
}

export const AVAILABLE_HARNESSES = ['Codex', 'Pi'] as const;
export const MODELS_BY_HARNESS: Readonly<Record<string, readonly string[]>> = {
  Codex: ['gpt-6.1-sol', 'gpt-6-luna'],
  Pi: ['claude-sonnet-4.5', 'gpt-6.1-sol'],
};

export function getChatFixtures(language: MobileLanguage): LocalizedChatFixtures {
  if (language === 'zh-CN') {
    return {
      earlierMessages: [
        {
          id: 'earlier-u1',
          role: 'user',
          timestamp: '14:20',
          dateLabel: '12 月 9 日  14:20',
          text: '日常进展留在目标中，只有重要发布时再通知我。',
        },
        {
          id: 'earlier-a1',
          role: 'assistant',
          timestamp: '14:20',
          text: '已记下这个偏好。后续会把普通进展留在目标内。',
          blocks: [
            {
              kind: 'paragraph',
              segments: [{ text: '已记下这个偏好。后续会把普通进展留在目标内。' }],
            },
          ],
        },
      ],
      initialMessages: [
        {
          id: 'm-u1',
          role: 'user',
          timestamp: '16:12',
          dateLabel: '12 月 9 日  星期三',
          collapsible: true,
          text: '请基于你对我的了解，结合维果茨基的「最近发展区」理论，每天为我写一篇拓展认知边界的文章。每篇最好结合不同学科的真实案例、给出循序渐进的解释，并在末尾附两个能引发深度思考的问题。',
        },
        {
          id: 'm-a1',
          role: 'assistant',
          timestamp: '16:12',
          runTitle: '每日认知拓展文章',
          runDuration: '8 秒',
          text: '每日认知拓展文章\n已经为你创建长期目标。文章会跨学科选题，借助案例、循序渐进的解释和思考题，贴近你的最近发展区。09:00 每天早上，北京时间。首篇将在 12 月 10 日送达。',
          blocks: [
            { kind: 'heading', text: '每日认知拓展文章' },
            {
              kind: 'paragraph',
              segments: [
                { text: '已经为你创建长期目标。文章会' },
                { text: '跨学科选题', bold: true },
                { text: '，借助案例、循序渐进的解释和思考题，贴近你的最近发展区。' },
              ],
            },
            {
              kind: 'callout',
              time: '09:00',
              cadence: '每天早上，北京时间',
              note: '首篇将在 12 月 10 日送达。',
            },
            {
              kind: 'paragraph',
              segments: [{ text: '我会根据你之后的反馈，调整难度与方向。' }],
            },
          ],
          steps: [
            { id: 's1', label: '收到消息', time: '16:11:56' },
            {
              id: 's2',
              label: '创建长期目标',
              time: '16:11:58',
              details: [
                { key: '目标名称', value: '每日认知拓展文章' },
                { key: '结果', value: '已创建长期目标并关联每日触发规则。' },
              ],
            },
            { id: 's3', label: '设置下次触发日程', time: '16:12:01' },
            { id: 's4', label: '已回复', time: '16:12:04', completed: true },
          ],
        },
      ],
      runningUserMessage: {
        id: 'm-run-u1',
        role: 'user',
        timestamp: '16:18',
        text: '发布清单里还缺哪些项？',
      },
      runningActivity: '正在读取发布清单',
      approvalUserMessage: {
        id: 'm-app-u1',
        role: 'user',
        timestamp: '16:18',
        text: '在发布清单里补充安装包校验和检查步骤。',
      },
      pendingApproval: {
        id: 'apr-1',
        title: '允许修改这些文件吗？',
        summary: 'release/checklist.md',
        reason: '在发布清单末尾增加安装包校验和验证步骤。',
        filePath: 'release/checklist.md',
        directory: '~/Projects/hi-harness',
      },
      goalChats: [
        { id: 'g1', title: '每日认知拓展文章' },
        { id: 'g2', title: 'Friday release' },
        { id: 'g3', title: '周四团队周报' },
      ],
      sideChats: [
        { id: 'sc1', title: '周五的试用安排' },
        { id: 'sc2', title: '客户月报的两张新图' },
        { id: 'sc3', title: '发布准备', isFolder: true },
      ],
      referenceableChats: [
        { id: 'sc1', title: '周五的试用安排' },
        { id: 'sc2', title: '客户月报的两张新图' },
      ],
    };
  }

  return {
    earlierMessages: [
      {
        id: 'earlier-u1',
        role: 'user',
        timestamp: '14:20',
        dateLabel: 'Dec 9 at 14:20',
        text: 'Keep routine updates in the goal. Only notify me about major releases.',
      },
      {
        id: 'earlier-a1',
        role: 'assistant',
        timestamp: '14:20',
        text: "Got it. I'll keep routine updates in the goal.",
        blocks: [
          {
            kind: 'paragraph',
            segments: [{ text: "Got it. I'll keep routine updates in the goal." }],
          },
        ],
      },
    ],
    initialMessages: [
      {
        id: 'm-u1',
        role: 'user',
        timestamp: '16:12',
        dateLabel: 'Wednesday, Dec 9',
        collapsible: true,
        text: "Use Vygotsky's zone of proximal development to write me a daily essay that stretches what I know. Connect different fields with concrete examples, build step by step, and finish with two questions that push my thinking further.",
      },
      {
        id: 'm-a1',
        role: 'assistant',
        timestamp: '16:12',
        runTitle: 'A daily essay',
        runDuration: '8 sec',
        text: "A daily essay\nI've set up a long-term goal. Each essay will connect different fields, using examples and questions to build on what you know. 09:00 Every day, Beijing time. Your first essay arrives on Dec 10.",
        blocks: [
          { kind: 'heading', text: 'A daily essay' },
          {
            kind: 'paragraph',
            segments: [
              { text: "I've set up a long-term goal. Each essay will " },
              { text: 'connect different fields', bold: true },
              { text: ', using examples and questions to build on what you know.' },
            ],
          },
          {
            kind: 'callout',
            time: '09:00',
            cadence: 'Every day, Beijing time',
            note: 'Your first essay arrives on Dec 10.',
          },
          {
            kind: 'paragraph',
            segments: [{ text: "I'll adjust the topics and difficulty as you go." }],
          },
        ],
        steps: [
          { id: 's1', label: 'Received message', time: '16:11:56' },
          {
            id: 's2',
            label: 'Created goal',
            time: '16:11:58',
            details: [
              { key: 'Goal name', value: 'A daily essay' },
              { key: 'Result', value: 'Created a long-term goal.' },
            ],
          },
          { id: 's3', label: 'Scheduled next run', time: '16:12:01' },
          { id: 's4', label: 'Replied', time: '16:12:04', completed: true },
        ],
      },
    ],
    runningUserMessage: {
      id: 'm-run-u1',
      role: 'user',
      timestamp: '16:18',
      text: "What's still missing from the release checklist?",
    },
    runningActivity: 'Reading the release checklist',
    approvalUserMessage: {
      id: 'm-app-u1',
      role: 'user',
      timestamp: '16:18',
      text: 'Add the installer checksum check to the release checklist.',
    },
    pendingApproval: {
      id: 'apr-1',
      title: 'Allow these file changes?',
      summary: 'release/checklist.md',
      reason: 'Add a final step to verify installer checksums before release.',
      filePath: 'release/checklist.md',
      directory: '~/Projects/hi-harness',
    },
    goalChats: [
      { id: 'g1', title: 'A daily essay' },
      { id: 'g2', title: 'Friday release' },
      { id: 'g3', title: 'Thursday team update' },
    ],
    sideChats: [
      { id: 'sc1', title: "Friday's trial" },
      { id: 'sc2', title: 'Two new charts for the client' },
      { id: 'sc3', title: 'Release prep', isFolder: true },
    ],
    referenceableChats: [
      { id: 'sc1', title: "Friday's trial" },
      { id: 'sc2', title: 'Two new charts for the client' },
    ],
  };
}
