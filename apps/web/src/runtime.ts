import type { Hub } from './hub-e2ee';
import type { ApprovalDecision, RunStep } from './ui/index';

export interface Agent {
  agentId: string;
  name: string;
}
export interface Conversation {
  conversationId: string;
  title: string;
  purpose?: 'main' | 'history' | 'goal';
  goalId?: string;
  sidechatArchived?: boolean;
}
export interface WorkItem {
  title: string;
  state: string;
  goalId?: string;
  taskId?: string;
  worker?: string;
}
export interface Notice {
  title: string;
  summary: string;
  conversationId: string;
  createdAt: string;
  seen?: boolean;
}
export interface Approval {
  id: string;
  kind: string;
  details: unknown;
}
export type Permission = 'ask' | 'auto' | 'full';
export interface Snapshot {
  conversationId: string;
  profileId: string;
  permission?: Permission;
  status: string;
  canSend?: boolean;
  runId?: string;
  messages: { id: string; role: 'assistant' | 'user'; text: string; createdAt?: string }[];
  events?: {
    runId: string;
    event: {
      type: string;
      approvalRef: string;
      request: Approval;
      callId: string;
      name: string;
      failed: boolean;
      input?: string;
      output?: string;
    };
  }[];
}
export function runDetails(chat: Snapshot) {
  const approvals = new Map<string, Approval>(),
    steps = new Map<string, RunStep>();
  for (const { event: e, runId } of chat.events ?? []) {
    if (chat.runId && runId !== chat.runId) continue;
    if (e.type === 'approval_required' && chat.status === 'awaiting_approval')
      approvals.set(e.approvalRef, e.request);
    if (e.type === 'approval_resolved') approvals.delete(e.approvalRef);
    if (e.type === 'tool_started' || e.type === 'tool_completed')
      steps.set(e.callId, {
        name: e.name,
        detail: e.output ?? e.input,
        status: e.failed ? 'failed' : e.type === 'tool_completed' ? 'done' : 'running',
      });
  }
  return { approvals: [...approvals.values()], steps: [...steps.values()] };
}
type Page<T> = { items: T[] };
type Activity = {
  received: { event: { client: { app: string }; body: unknown }; receive_timestamp: string };
};
type Update = { title: string; content: string; publishedAt: string; conversationId: string };
export const decisions = { once: 'allow', always: 'allow-always', deny: 'deny' };
export function runtime(hub: Hub, agentId: string) {
  const get = <T>(path: string, body?: unknown) => hub.request<T>('/v1/' + path, body, agentId);
  const chat = (id: string) => 'chat/conversations/' + encodeURIComponent(id);
  // The current Runtime exposes the catalog at /conversations and per-conversation commands.
  // Compact gateways expose /chat/conversations plus /chat/messages.
  let compact: boolean | undefined;
  const unsupported = (error: unknown) =>
    [403, 404, 405].includes((error as { status: number }).status);
  async function optionalPage<T>(path: string): Promise<Page<T>> {
    try {
      return await get<Page<T>>(path);
    } catch (e) {
      if (unsupported(e)) return { items: [] };
      throw e;
    }
  }
  return {
    async conversations() {
      let result: Page<Conversation> | Conversation[];
      if (compact === false) result = await get<Page<Conversation>>('conversations');
      else
        try {
          result = await get<Page<Conversation> | Conversation[]>('chat/conversations');
          compact = true;
        } catch (error) {
          if (!unsupported(error)) throw error;
          result = await get<Page<Conversation>>('conversations');
          compact = false;
        }
      return (Array.isArray(result) ? result : result.items)
        .filter((c) => !c.sidechatArchived)
        .sort((a, b) => Number(b.purpose === 'main') - Number(a.purpose === 'main'));
    },
    snapshot: (id: string) =>
      get<Snapshot>(compact ? 'chat/snapshot?conversationId=' + encodeURIComponent(id) : chat(id)),
    send: (id: string, text: string, clientMessageId: string) =>
      compact
        ? get('chat/messages', { conversationId: id, text, clientMessageId })
        : get(chat(id) + '/messages', { text, clientMessageId }),
    interrupt: (id: string) => get(chat(id) + '/interrupt', {}),
    approve: (id: string, approvalId: string, decision: ApprovalDecision) =>
      get(chat(id) + '/approvals', { approvalId, decision: decisions[decision] }),
    permission: (id: string, profileId: string, permission: Permission) =>
      get(chat(id) + '/runtime', { profileId, permission }),
    async work() {
      const [goals, tasks, pending] = await Promise.all(
        ['goals?limit=100', 'tasks?limit=100', 'tasks?limit=100&state=awaiting_confirmation'].map(
          (path) => get<Page<WorkItem>>(path),
        ),
      );
      return [
        goals!.items,
        tasks!.items.filter((t) => t.state !== 'awaiting_confirmation'),
        pending!.items,
      ];
    },
    async feed() {
      const [notices, updates, activity] = await Promise.all([
        get<Page<Notice>>('notifications'),
        optionalPage<Update>('goal-updates'),
        optionalPage<Activity>('events?limit=50'),
      ]);
      const events = activity.items.map(({ received: { event, receive_timestamp } }) => ({
        title: event.client.app,
        summary: typeof event.body === 'string' ? event.body : JSON.stringify(event.body),
        createdAt: receive_timestamp,
        conversationId: '',
        seen: true,
      }));
      return [
        ...notices.items,
        ...events,
        ...updates.items.map((u) => ({
          title: u.title,
          summary: u.content,
          createdAt: u.publishedAt,
          conversationId: u.conversationId,
          seen: true,
        })),
      ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
  };
}
export type Runtime = ReturnType<typeof runtime>;
