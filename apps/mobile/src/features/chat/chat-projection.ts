import type {
  ChatMessage,
  ChatSnapshot,
  ConversationRun,
  JsonValue,
  RuntimeApproval,
} from '@hi-harness/contracts';

export interface DerivedRunStep {
  readonly id: string;
  readonly title: string;
  readonly status: 'done' | 'running' | 'failed';
  readonly time?: string | undefined;
  readonly detail?: string | undefined;
  readonly output?: string | undefined;
}

export interface FormattedApproval {
  readonly id: string;
  readonly kind: RuntimeApproval['kind'];
  readonly title: string;
  readonly summary: string;
  readonly targetPath?: string | undefined;
  readonly command?: string | undefined;
  readonly files?: readonly string[] | undefined;
  readonly rawDetails: string;
  readonly canAllowAlways: boolean;
}

/**
 * Derive currently pending RuntimeApproval items for the active run from ChatSnapshot.events,
 * matching Desktop's exact protocol semantics.
 */
export function derivePendingApprovals(chat: ChatSnapshot | null | undefined): RuntimeApproval[] {
  const pending = new Map<string, RuntimeApproval>();
  if (chat?.status === 'awaiting_approval') {
    for (const { runId, event } of chat.events) {
      if (runId !== chat.runId) continue;
      if (event.type === 'approval_required') pending.set(event.approvalRef, event.request);
      if (event.type === 'approval_resolved') pending.delete(event.approvalRef);
    }
  }
  return [...pending.values()];
}

/**
 * Derive incremental streaming assistant text for the currently active run when the final
 * persisted assistant message has not yet been committed.
 */
export function deriveStreamingText(chat: ChatSnapshot | null | undefined): string {
  if (!chat || !chat.runId) return '';
  if (!['starting', 'running', 'awaiting_approval', 'queued'].includes(chat.status)) return '';
  const chunks = new Map<string, string>();
  const order: string[] = [];
  for (const { runId, event } of chat.events) {
    if (runId !== chat.runId) continue;
    if (event.type === 'text') {
      if (!chunks.has(event.itemId)) order.push(event.itemId);
      const prev = chunks.get(event.itemId) ?? '';
      chunks.set(event.itemId, event.mode === 'replace' ? event.text : prev + event.text);
    }
  }
  return order
    .map((id) => chunks.get(id) ?? '')
    .join('')
    .trim();
}

/**
 * Filter ChatSnapshot.messages to user-visible bubbles, excluding internal event/session triggers.
 */
export function visibleChatMessages(chat: ChatSnapshot | null | undefined): ChatMessage[] {
  if (!chat) return [];
  return chat.messages.filter((msg) => {
    if (msg.origin === 'event' || msg.origin === 'session') return false;
    if (msg.source?.kind === 'event' || msg.source?.kind === 'session') return false;
    return Boolean(msg.text.trim() || msg.quote || msg.references?.length || msg.card);
  });
}

/**
 * Merge newly fetched earlier page messages in front of existing messages, preserving uniqueness.
 */
export function mergeEarlierMessages(
  earlier: readonly ChatMessage[],
  current: readonly ChatMessage[],
): ChatMessage[] {
  const seen = new Set<string>();
  const merged: ChatMessage[] = [];
  for (const msg of [...earlier, ...current]) {
    if (seen.has(msg.id)) continue;
    seen.add(msg.id);
    merged.push(msg);
  }
  return merged;
}

function asRecord(value: JsonValue): Record<string, JsonValue> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, JsonValue>;
  }
  return null;
}

function stringField(
  record: Record<string, JsonValue> | null,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

export function formatRuntimeApproval(approval: RuntimeApproval): FormattedApproval {
  const rec = asRecord(approval.details);
  const command = stringField(rec, ['command', 'cmd', 'script']);
  const targetPath = stringField(rec, ['cwd', 'directory', 'path', 'filePath', 'uri', 'url']);
  const toolName = stringField(rec, ['toolName', 'tool', 'name', 'action']);
  const reason = stringField(rec, ['reason', 'description', 'summary', 'message']);

  const files: string[] = [];
  if (rec && Array.isArray(rec.files)) {
    for (const item of rec.files) {
      if (typeof item === 'string' && item.trim()) files.push(item.trim());
      else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const p = stringField(item as Record<string, JsonValue>, ['path', 'file', 'name']);
        if (p) files.push(p);
      }
    }
  } else if (rec && Array.isArray(rec.paths)) {
    for (const item of rec.paths) {
      if (typeof item === 'string' && item.trim()) files.push(item.trim());
    }
  }

  let title = 'Approval requested';
  if (approval.kind === 'file-change') title = 'Allow file changes';
  else if (approval.kind === 'command') title = 'Allow running command';
  else if (approval.kind === 'tool')
    title = toolName ? `Allow tool: ${toolName}` : 'Allow tool call';
  else if (approval.kind === 'resource') title = 'Allow resource access';

  const summary =
    reason ??
    command ??
    (files.length > 0 ? files.join(', ') : targetPath) ??
    toolName ??
    'The Harness needs your approval to continue.';

  let rawDetails = '';
  try {
    rawDetails = JSON.stringify(approval.details, null, 2);
  } catch {
    rawDetails = String(approval.details ?? '');
  }

  return {
    id: approval.id,
    kind: approval.kind,
    title,
    summary,
    ...(targetPath ? { targetPath } : {}),
    ...(command ? { command } : {}),
    ...(files.length > 0 ? { files } : {}),
    rawDetails,
    canAllowAlways: approval.scope === 'session' || approval.source === 'native',
  };
}

export function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatDetailedTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function deriveRunSteps(
  snapshot: ChatSnapshot | null | undefined,
  runDetail: ConversationRun | null | undefined,
  targetRunId?: string,
): DerivedRunStep[] {
  const steps: DerivedRunStep[] = [];

  if (runDetail) {
    steps.push({
      id: `${runDetail.runId}-start`,
      title: 'Started run',
      status: 'done',
      time: formatDetailedTime(runDetail.startedAt),
    });

    const toolCalls = new Map<string, DerivedRunStep>();
    for (const message of runDetail.messages) {
      for (const part of message.content) {
        if (part.type === 'tool_call') {
          const step: DerivedRunStep = {
            id: part.callId,
            title: part.name,
            status: 'running',
            time: formatDetailedTime(message.createdAt),
            ...(part.arguments ? { detail: part.arguments } : {}),
          };
          toolCalls.set(part.callId, step);
          steps.push(step);
        } else if (part.type === 'tool_result') {
          const existing = toolCalls.get(part.callId);
          const outputText =
            part.content ??
            (part.result !== undefined ? JSON.stringify(part.result, null, 2) : undefined);
          if (existing) {
            const idx = steps.findIndex((s) => s.id === existing.id);
            if (idx >= 0) {
              steps[idx] = {
                ...existing,
                status: part.isError ? 'failed' : 'done',
                ...(outputText ? { output: outputText } : {}),
              };
            }
          } else {
            steps.push({
              id: `res-${part.callId}`,
              title: part.name,
              status: part.isError ? 'failed' : 'done',
              time: formatDetailedTime(message.createdAt),
              ...(outputText ? { output: outputText } : {}),
            });
          }
        }
      }
    }

    if (runDetail.endedAt) {
      steps.push({
        id: `${runDetail.runId}-end`,
        title:
          runDetail.status === 'succeeded'
            ? 'Replied'
            : runDetail.status === 'cancelled'
              ? 'Stopped'
              : 'Ended with error',
        status: runDetail.status === 'failed' ? 'failed' : 'done',
        time: formatDetailedTime(runDetail.endedAt),
      });
    }
    return steps;
  }

  // Fallback to live ChatSnapshot.events for an active in-progress run
  const rid = targetRunId ?? snapshot?.runId;
  if (!snapshot || !rid) return [];

  const indexByCallId = new Map<string, number>();
  for (const entry of snapshot.events) {
    if (entry.runId !== rid) continue;
    const ev = entry.event;
    if (ev.type === 'started') {
      steps.push({ id: `ev-${ev.sequence}`, title: 'Started run', status: 'done' });
    } else if (ev.type === 'tool_started') {
      indexByCallId.set(ev.callId, steps.length);
      steps.push({
        id: ev.callId,
        title: ev.name,
        status: 'running',
        ...(ev.input ? { detail: ev.input } : {}),
      });
    } else if (ev.type === 'tool_completed') {
      const idx = indexByCallId.get(ev.callId);
      const outputText =
        ev.output ?? (ev.result !== undefined ? JSON.stringify(ev.result, null, 2) : undefined);
      if (idx !== undefined && steps[idx]) {
        steps[idx] = {
          ...steps[idx],
          status: ev.failed ? 'failed' : 'done',
          ...(outputText ? { output: outputText } : {}),
        };
      } else {
        steps.push({
          id: ev.callId,
          title: ev.name,
          status: ev.failed ? 'failed' : 'done',
          ...(outputText ? { output: outputText } : {}),
        });
      }
    } else if (ev.type === 'terminal') {
      steps.push({
        id: `term-${ev.sequence}`,
        title:
          ev.state === 'succeeded'
            ? 'Replied'
            : ev.state === 'cancelled'
              ? 'Stopped'
              : 'Ended with error',
        status: ev.state === 'failed' ? 'failed' : 'done',
      });
    }
  }
  return steps;
}
