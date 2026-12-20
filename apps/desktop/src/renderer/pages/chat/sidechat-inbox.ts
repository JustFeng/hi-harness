import type { SidechatSummary } from '@hi-harness/contracts';

export type InboxEntry = {
  status: SidechatSummary['status'];
  updatedAt: string;
  seen: boolean;
  inboxReturnAt?: number;
};

export function updateInbox(
  previous: ReadonlyMap<string, InboxEntry>,
  sessions: SidechatSummary[],
  selectedId: string | undefined,
  now: number,
) {
  const next = new Map<string, InboxEntry>();
  for (const {
    conversationId,
    status,
    createdAt,
    updatedAt = createdAt,
    archived,
    autoSettled,
  } of sessions) {
    if (archived) continue;
    const last = previous.get(conversationId);
    const returned = last?.status === 'running' && status !== 'running' && status !== undefined;
    const seen =
      selectedId === conversationId ||
      (!returned && last?.seen === true && last.updatedAt === updatedAt && last.status === status);
    const entry: InboxEntry = { status, updatedAt, seen };
    if (!seen && (status === 'attention' || (status === 'review' && !autoSettled))) {
      if (returned) entry.inboxReturnAt = now;
      else if (last?.inboxReturnAt !== undefined) entry.inboxReturnAt = last.inboxReturnAt;
    }
    next.set(conversationId, entry);
  }
  return next;
}

export function inboxStatus(session: SidechatSummary, seen: boolean) {
  if (session.status === 'running' || session.status === 'attention') return session.status;
  return session.status === 'review' && !session.autoSettled && !seen ? 'review' : 'done';
}
