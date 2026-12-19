import { createHash } from 'node:crypto';
import {
  dataScopeKey,
  mobileReminderDeviceLimit,
  type MobileNotice,
  type MobileReminderSettings,
  type RequestContext,
} from '@hi-harness/contracts';
import type { StorageService, StorageTransaction } from '@hi-harness/storage';
import { hasAttentionReceipt } from './read-receipts.js';

type Pending = { notice: MobileNotice; due: number; devices: string[] };
type Inbox = {
  settings: MobileReminderSettings;
  pending: Pending[];
  // An explicit opt-out survives token replacement and temporary loss of registration.
  disabledDeviceIds?: string[];
};
type Outcome = 'read' | 'muted' | 'claimed';
const inboxes = 'mobile-reminder-settings',
  outcomes = 'mobile-reminder-outcomes';
const initial = (): Inbox => ({
  settings: {
    speak: 'normal',
    progress: 'normal',
    todo: 'normal',
    delaySeconds: 15,
    deviceIds: [],
  },
  pending: [],
});
const key = (ctx: RequestContext, n: MobileNotice) =>
  createHash('sha256')
    .update(JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId, n.kind, n.id]))
    .digest('hex');
const scopeKey = (ctx: RequestContext) =>
  JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId]);

export interface MobileReminderDependencies {
  storage: StorageService;
  pairedDevices?: (ctx: RequestContext) => string[];
  registeredDevices?: (ctx: RequestContext) => string[];
  // Resolve active sessions before the final read check. No external send occurs here.
  prepare?: (
    ctx: RequestContext,
    devices: string[],
  ) => Promise<(notice: MobileNotice, devices: string[], id: string) => Promise<void>>;
  trace?: (event: string, fields: Record<string, string | number>) => void;
  now?: () => number;
  onError: (error: unknown) => void;
}

// The source list owns content. Only references and the original target set are queued.
// A terminal claim precedes network I/O. A crash can lose a reminder, never replay it.
export function createMobileReminders(deps: MobileReminderDependencies) {
  const now = deps.now ?? Date.now;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<void>>();
  let closed = false;
  const transaction = <T>(ctx: RequestContext, f: (t: StorageTransaction) => Promise<T>) =>
    deps.storage.transaction(ctx, f);
  const get = async (t: StorageTransaction, ctx: RequestContext) =>
    t.get<Inbox>(inboxes, ctx.principalId);
  // Pairing determines selection. A token is only required at delivery time.
  function resolve(ctx: RequestContext, box = initial()) {
    if (!deps.pairedDevices) return box;
    const paired = new Set(deps.pairedDevices(ctx));
    const disabled = new Set(box.disabledDeviceIds);
    const selected = new Set(box.settings.deviceIds.filter((id) => paired.has(id)));
    for (const id of paired) {
      if (selected.size >= mobileReminderDeviceLimit) break;
      if (!disabled.has(id)) selected.add(id);
    }
    box.settings.deviceIds = [...selected];
    return box;
  }
  async function done(t: StorageTransaction, ctx: RequestContext, n: MobileNotice, state: Outcome) {
    const id = key(ctx, n);
    if (await t.get(outcomes, id)) return false;
    await t.put(outcomes, { id, expectedRevision: null, value: state });
    deps.trace?.(state, { traceId: id, source: n.kind });
    return true;
  }
  async function change<T>(
    ctx: RequestContext,
    op: (box: Inbox, t: StorageTransaction) => Promise<T>,
  ) {
    const result = await transaction(ctx, async (t) => {
      const row = await get(t, ctx),
        box = resolve(ctx, row?.value);
      const before = JSON.stringify(box);
      const value = await op(box, t);
      if (before !== JSON.stringify(box))
        await t.put(inboxes, {
          id: ctx.principalId,
          expectedRevision: row?.revision ?? null,
          value: box,
        });
      return { value, due: box.pending[0]?.due };
    });
    arm(ctx, result.due);
    return result.value;
  }
  function arm(ctx: RequestContext, due: number | undefined) {
    const id = scopeKey(ctx);
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (closed || due === undefined || !deps.prepare) return;
    const handle = setTimeout(
      () => {
        timers.delete(id);
        void drain(ctx).catch((error) => {
          deps.onError(error);
          if (!timers.has(id)) arm(ctx, now() + 5000);
        });
      },
      Math.max(0, Math.min(due - now(), 60000)),
    );
    handle.unref();
    timers.set(id, handle);
  }
  function drain(ctx: RequestContext) {
    const id = scopeKey(ctx);
    const current = running.get(id);
    if (current) return current;
    const work = processDue(ctx).finally(() => running.delete(id));
    running.set(id, work);
    return work;
  }
  async function processDue(ctx: RequestContext) {
    const prepare = deps.prepare;
    if (!prepare || closed) return;
    while (!closed) {
      const next = await transaction(ctx, async (t) => (await get(t, ctx))?.value.pending[0]);
      if (!next || next.due > now()) {
        arm(ctx, next?.due);
        return;
      }
      const id = key(ctx, next.notice);
      const dispatch = await prepare(ctx, next.devices);
      if (closed) return;
      const targets = await change(ctx, async (box, t) => {
        const index = box.pending.findIndex((row) => key(ctx, row.notice) === id);
        if (index === -1) return [];
        const { notice, devices } = box.pending.splice(index, 1)[0]!;
        const selected = devices.filter((d) => box.settings.deviceIds.includes(d));
        const seen =
          notice.kind === 'speak' &&
          (await hasAttentionReceipt(t, ctx, notice.conversationId, notice.id));
        const active = selected.length > 0 && box.settings[notice.kind] !== 'off';
        if (
          !(await done(t, ctx, notice, seen ? 'read' : active ? 'claimed' : 'muted')) ||
          seen ||
          !active
        )
          return [];
        return selected;
      });
      if (!closed && targets.length) {
        try {
          await dispatch(next.notice, targets, id);
        } catch (error) {
          deps.onError(error);
        }
      }
    }
  }
  return {
    async settings(ctx: RequestContext) {
      return {
        settings: await transaction(
          ctx,
          async (t) => resolve(ctx, (await get(t, ctx))?.value).settings,
        ),
        deliveryEnabled: !!deps.prepare,
      };
    },
    async configure(ctx: RequestContext, settings: MobileReminderSettings) {
      await change(ctx, async (box, t) => {
        const disabled = new Set(box.disabledDeviceIds);
        for (const id of box.settings.deviceIds)
          if (!settings.deviceIds.includes(id)) disabled.add(id);
        for (const id of settings.deviceIds) disabled.delete(id);
        box.disabledDeviceIds = [...disabled];
        box.settings = settings;
        const keep: Pending[] = [];
        for (const row of box.pending) {
          row.devices = row.devices.filter((d) => settings.deviceIds.includes(d));
          if (settings[row.notice.kind] === 'off' || !row.devices.length)
            await done(t, ctx, row.notice, 'muted');
          else keep.push(row);
        }
        box.pending = keep;
      });
      return { settings, deliveryEnabled: !!deps.prepare };
    },
    async published(ctx: RequestContext, notice: MobileNotice) {
      if (!deps.prepare || closed || ctx.principalId !== ctx.scope.accountId) return;
      try {
        await change(ctx, async (box, t) => {
          const timing = box.settings[notice.kind];
          const registered = deps.registeredDevices?.(ctx);
          const devices = box.settings.deviceIds.filter(
            (id) => !registered || registered.includes(id),
          );
          if (
            timing === 'off' ||
            !devices.length ||
            (await t.get(outcomes, key(ctx, notice))) ||
            box.pending.some((e) => e.notice.kind === notice.kind && e.notice.id === notice.id)
          )
            return;
          if (box.pending.length >= 256) {
            await done(t, ctx, notice, 'muted');
            return;
          }
          deps.trace?.('queued', {
            traceId: key(ctx, notice),
            source: notice.kind,
            delaySeconds: timing === 'urgent' ? 0 : box.settings.delaySeconds,
          });
          box.pending.push({
            notice,
            devices,
            due: now() + (timing === 'urgent' ? 0 : box.settings.delaySeconds * 1000),
          });
          box.pending.sort((a, b) => a.due - b.due);
        });
      } catch (error) {
        deps.onError(error);
      }
    },
    async mark(ctx: RequestContext, kind: 'progress' | 'todo', ids: string[]) {
      if (!deps.prepare || closed) return;
      const seen = new Set(ids);
      await change(ctx, async (box, t) => {
        if (box.settings[kind] === 'off' || !box.settings.deviceIds.length) return;
        // A fast reader may beat the post-commit enqueue.
        for (const id of seen) await done(t, ctx, { kind, id }, 'read');
        box.pending = box.pending.filter((r) => r.notice.kind !== kind || !seen.has(r.notice.id));
      });
    },
    async resume(ctx: RequestContext) {
      if (!closed && deps.prepare)
        arm(ctx, await transaction(ctx, async (t) => (await get(t, ctx))?.value.pending[0]?.due));
    },
    drain,
    async close() {
      closed = true;
      for (const h of timers.values()) clearTimeout(h);
      timers.clear();
      await Promise.allSettled(running.values());
    },
  };
}
