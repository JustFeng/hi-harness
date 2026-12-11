import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

export type MobileLanguage = 'en' | 'zh-CN';

const enMessages = {
  brand: 'hi harness',
  assistantName: 'Hai',
  'nav.mainChat': 'Main chat',
  'nav.work': 'Work',
  'nav.notifications': 'Notifications',
  'nav.goalChats': 'Goal chats',
  'nav.sideChats': 'Side chats',
  'nav.settings': 'Settings',
  'nav.workbench': 'UI Workbench',
  'chat.loadEarlier': 'Load earlier messages',
  'chat.showMore': 'Show more',
  'chat.showLess': 'Show less',
  'chat.completed': 'Completed',
  'chat.running': 'Running',
  'chat.waitingApproval': 'Waiting for approval',
  'chat.viewSteps': 'View steps',
  'chat.copied': 'Copied',
  'chat.messagePlaceholder': 'Message Hai',
  'chat.permission.ask': 'Request approval',
  'chat.permission.auto': 'Automatic review',
  'chat.permission.full': 'Full access',
  'chat.permission.askDesc': 'Ask before changing files, running commands, or calling tools.',
  'chat.permission.autoDesc': 'Review routine actions automatically and ask for sensitive ones.',
  'chat.permission.fullDesc': 'Run actions without asking. Tap again to confirm.',
  'chat.permission.confirmFull': 'Tap again to confirm enabling full access',
  'chat.permission.scopeMain': 'Shared by main and goal chats, starting next run.',
  'chat.sheet.messageActions': 'Message actions',
  'chat.sheet.quoteMessage': 'Quote message',
  'chat.sheet.copyText': 'Copy text',
  'chat.sheet.addToMessage': 'Add to message',
  'chat.sheet.choosePhoto': 'Choose photo',
  'chat.sheet.chooseFile': 'Choose file',
  'chat.sheet.referenceChat': 'Reference a chat',
  'chat.sheet.searchChats': 'Search chats',
  'chat.sheet.chatOptions': 'Chat options',
  'chat.sheet.model': 'Model',
  'chat.sheet.harness': 'Harness',
  'chat.sheet.selectModel': 'Select model',
  'chat.sheet.selectHarness': 'Select Harness',
  'chat.sheet.availableModels': 'Available {harness} models',
  'chat.sheet.runDetails': 'Run details',
  'chat.sheet.steps': 'Steps',
  'chat.sheet.permission': 'Permissions',
  'chat.approval.details': 'Details',
  'chat.approval.deny': 'Deny',
  'chat.approval.approveOnce': 'Approve once',
  'chat.approval.alwaysSession': 'Always allow for this session',
  'chat.approval.filesToChange': 'Files to change',
  'chat.approval.directory': 'Directory',
  'chat.approval.approvedNotice': 'Approved once — resuming run',
  'chat.approval.deniedNotice': 'Request denied',
  'chat.sendFailed': 'Failed to send. Tap to retry.',
  'chat.retry': 'Retry',
  'chat.quoting': 'Quoting',
  'chat.attachmentPending': 'Attachments will be enabled after the Runtime attachment API review.',
  'workbench.title': 'UI Workbench',
  'workbench.theme': 'Theme',
  'workbench.language': 'Language',
  'workbench.light': 'Light',
  'workbench.dark': 'Dark',
  'workbench.primitives': 'Core primitives',
  'workbench.domain': 'Chat domain components',
  'workbench.openSheet': 'Preview BottomSheet',
  'workbench.sheetSampleTitle': 'Sample sheet',
  'workbench.sheetSampleBody':
    'Single canonical @gorhom/bottom-sheet wrapper shared across all pickers, actions, and confirmations.',
  'workbench.demoStates': 'Main chat preview states',
  'workbench.stateDefault': 'Completed reply (001)',
  'workbench.stateRunning': 'Run in progress (010)',
  'workbench.stateApproval': 'Approval required (028)',
} as const;

export type MobileMessageKey = keyof typeof enMessages;

const zhMessages: Record<MobileMessageKey, string> = {
  brand: 'hi harness',
  assistantName: '小嗨',
  'nav.mainChat': '主聊',
  'nav.work': '工作',
  'nav.notifications': '通知',
  'nav.goalChats': '目标会话',
  'nav.sideChats': '旁聊',
  'nav.settings': '设置',
  'nav.workbench': '组件工作台',
  'chat.loadEarlier': '加载更早消息',
  'chat.showMore': '展开全文',
  'chat.showLess': '收起',
  'chat.completed': '已完成',
  'chat.running': '运行中',
  'chat.waitingApproval': '等待审批',
  'chat.viewSteps': '查看过程',
  'chat.copied': '已复制',
  'chat.messagePlaceholder': '发消息给小嗨',
  'chat.permission.ask': '每次询问',
  'chat.permission.auto': '替我审批',
  'chat.permission.full': '完全访问',
  'chat.permission.askDesc': '修改文件、运行命令或调用工具前先征求你的同意。',
  'chat.permission.autoDesc': '自动审批常规操作，遇到敏感操作时再询问你。',
  'chat.permission.fullDesc': '无需确认直接执行操作，再点一次确认开启。',
  'chat.permission.confirmFull': '再点一次确认开启完全访问',
  'chat.permission.scopeMain': '主聊与目标会话共用此设置，下次执行生效。',
  'chat.sheet.messageActions': '消息操作',
  'chat.sheet.quoteMessage': '引用消息',
  'chat.sheet.copyText': '复制内容',
  'chat.sheet.addToMessage': '添加到消息',
  'chat.sheet.choosePhoto': '选择照片',
  'chat.sheet.chooseFile': '选择文件',
  'chat.sheet.referenceChat': '引用历史会话',
  'chat.sheet.searchChats': '搜索会话',
  'chat.sheet.chatOptions': '聊天选项',
  'chat.sheet.model': '模型',
  'chat.sheet.harness': 'Harness',
  'chat.sheet.selectModel': '选择模型',
  'chat.sheet.selectHarness': '选择 Harness',
  'chat.sheet.availableModels': '可用 {harness} 模型',
  'chat.sheet.runDetails': '执行详情',
  'chat.sheet.steps': '执行步骤',
  'chat.sheet.permission': '执行权限',
  'chat.approval.details': '详情',
  'chat.approval.deny': '拒绝',
  'chat.approval.approveOnce': '仅本次允许',
  'chat.approval.alwaysSession': '本次会话始终允许',
  'chat.approval.filesToChange': '涉及文件',
  'chat.approval.directory': '目录',
  'chat.approval.approvedNotice': '已允许本次操作，继续执行',
  'chat.approval.deniedNotice': '已拒绝该请求',
  'chat.sendFailed': '发送失败，轻触重试。',
  'chat.retry': '重试',
  'chat.quoting': '引用',
  'chat.attachmentPending': '附件上传将在通用 Runtime 附件方案评审通过后接入。',
  'workbench.title': '组件工作台',
  'workbench.theme': '外观',
  'workbench.language': '语言',
  'workbench.light': '浅色',
  'workbench.dark': '深色',
  'workbench.primitives': '核心基础原语',
  'workbench.domain': '聊天领域组件',
  'workbench.openSheet': '预览底部弹层',
  'workbench.sheetSampleTitle': '弹层示例',
  'workbench.sheetSampleBody':
    '全站统一基于 @gorhom/bottom-sheet 的弹层原语，承载选择器、操作菜单与二次确认。',
  'workbench.demoStates': '主聊状态预览',
  'workbench.stateDefault': '常规回复 (001)',
  'workbench.stateRunning': '运行中 (010)',
  'workbench.stateApproval': '等待审批 (028)',
};

const tables: Record<MobileLanguage, Record<MobileMessageKey, string>> = {
  en: enMessages,
  'zh-CN': zhMessages,
};

interface LocaleContextValue {
  readonly language: MobileLanguage;
  setLanguage(language: MobileLanguage): void;
  t(key: MobileMessageKey, params?: Record<string, string>): string;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({
  initialLanguage = 'en',
  children,
}: {
  initialLanguage?: MobileLanguage;
  children: ReactNode;
}) {
  const [language, setLanguage] = useState<MobileLanguage>(initialLanguage);

  const value = useMemo<LocaleContextValue>(
    () => ({
      language,
      setLanguage,
      t(key, params) {
        let result = tables[language][key];
        if (params) {
          for (const [param, replacement] of Object.entries(params)) {
            result = result.replaceAll(`{${param}}`, replacement);
          }
        }
        return result;
      },
    }),
    [language],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('useLocale must be used within LocaleProvider');
  return context;
}
