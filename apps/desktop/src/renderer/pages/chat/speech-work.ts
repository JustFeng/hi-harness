import type { ChatSnapshot, ConversationRunStatus } from '@hi-harness/contracts';

export type VoiceProgress = {
  status: ConversationRunStatus | 'submitted' | 'queued' | 'awaiting_input';
  toolCalls: number;
};
export type VoiceWork = {
  conversationId: string;
  messageId: string;
  text: string;
  progress: VoiceProgress;
};

export function isWorking(progress: VoiceProgress | undefined) {
  return !!progress && !['succeeded', 'failed', 'cancelled'].includes(progress.status);
}

// A later turn, or an already-running main chat, must never stand in for this receipt.
export function projectVoiceWork(task: VoiceWork, chat: ChatSnapshot): VoiceWork {
  if (chat.conversationId !== task.conversationId || !isWorking(task.progress)) return task;
  const run = chat.runs?.find(
    (r) => r.trigger.kind === 'human' && r.trigger.messageId === task.messageId,
  );
  const current = chat.turnMessageId === task.messageId;
  if (!run && !current) return task;
  const runId = run?.runId ?? chat.runId;
  const status = current && chat.status !== 'idle' ? chat.status : run?.status;
  if (!status) return task;
  const progress: VoiceProgress = {
    status:
      status === 'running' && runId && chat.userInputRequests?.some((req) => req.runId === runId)
        ? 'awaiting_input'
        : status,
    toolCalls: run?.toolCalls ?? task.progress.toolCalls,
  };
  if (progress.status === task.progress.status && progress.toolCalls === task.progress.toolCalls)
    return task;
  return { ...task, progress };
}
