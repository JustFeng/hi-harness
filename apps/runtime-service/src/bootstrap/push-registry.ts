import { createHash, randomUUID } from 'node:crypto';
import {
  ApplicationError,
  dataScopeKey,
  type RequestContext,
  type MobileNotice,
  type PushRegistration,
} from '@hi-harness/contracts';

export type PushTarget = { scope: string; registration: PushRegistration };
export type PushSource = 'mac_test' | 'ios_test' | MobileNotice['kind'];
export type PushTrace = (event: string, fields: Record<string, string | number>) => void;
export type PushProvider = (data: {
  target: PushRegistration;
  binding: string;
  source: PushSource;
  traceId: string;
}) => Promise<number>;
type Slot = {
  deviceId: string;
  read: () => PushTarget | undefined;
  save: (next: PushTarget | undefined, expected?: PushTarget) => Promise<void>;
  isActive: () => Promise<boolean>;
};
const digest = (id: string) => createHash('sha256').update(id).digest('hex');
export const pushScope = (ctx: RequestContext) =>
  JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId]);
function unavailable(): never {
  throw new ApplicationError('unavailable', 'Push service is not configured');
}
function missing(): never {
  throw new ApplicationError('conflict', 'Enable notifications on the selected phone first');
}

// Persistent slots reference the encrypted pairing record. A local handle is only an
// index for the current process. Legacy TLS login sessions have no pairing record.
export function createPushRegistry(provider: PushProvider | undefined, trace: PushTrace) {
  const slots = new Map<string, Slot>();
  const temporary = new Set<string>();
  function remove(session: string) {
    slots.delete(session);
    temporary.delete(session);
  }
  function current(session: string, slot: Slot, target: PushTarget) {
    return slots.get(session) === slot && slot.read() === target;
  }
  async function send(
    session: string,
    slot: Slot,
    target: PushTarget,
    source: PushSource,
    traceId: string,
  ) {
    if (!provider) unavailable();
    if (!current(session, slot, target)) missing();
    const binding = digest(slot.deviceId);
    const fields = { source, traceId, device: binding.slice(0, 12), provider: 'apns' };
    trace('dispatch', fields);
    let status: number;
    try {
      status = await provider({ target: target.registration, binding, source, traceId });
    } catch {
      trace('unknown', fields);
      throw new ApplicationError('unknown_outcome', 'Could not confirm push acceptance');
    }
    trace('result', { ...fields, status });
    switch (status) {
      case 200:
        return;
      case 410:
        if (current(session, slot, target)) await slot.save(undefined, target);
        throw new ApplicationError('conflict', 'APNs rejected this device token');
      case 403:
        throw new ApplicationError('forbidden', 'This phone is not approved for push testing');
      case 429:
        throw new ApplicationError('rate_limited', 'Wait before sending another test');
      default:
        throw new ApplicationError('unavailable', 'Push service did not confirm acceptance');
    }
  }
  function candidates(ctx: RequestContext, devices: string[]) {
    const owner = pushScope(ctx);
    return [...slots].reverse().flatMap(([session, slot]) => {
      if (!devices.includes(slot.deviceId)) return [];
      const target = slot.read();
      return target?.scope === owner ? [{ session, slot, target }] : [];
    });
  }
  async function test(ctx: RequestContext, deviceId: string, session?: string) {
    if (!provider) unavailable();
    const source = session ? 'ios_test' : 'mac_test';
    const traceId = randomUUID();
    for (const entry of candidates(ctx, [deviceId])) {
      if (session && session !== entry.session) continue;
      if (!(await entry.slot.isActive())) continue;
      await send(entry.session, entry.slot, entry.target, source, traceId);
      return traceId;
    }
    trace('no_registration', { source, traceId, device: digest(deviceId).slice(0, 12) });
    missing();
  }
  return {
    attach(handle: string, slot: Slot) {
      slots.set(digest(handle), slot);
      if (slot.read())
        trace('restored', { device: digest(slot.deviceId).slice(0, 12), provider: 'apns' });
    },
    detach(handle: string) {
      remove(digest(handle));
    },
    async register(
      session: string,
      deviceId: string,
      registration: PushRegistration,
      ctx: RequestContext,
      isActive: () => Promise<boolean>,
    ) {
      if (!provider) unavailable();
      let slot = slots.get(session);
      if (!slot) {
        if (temporary.size >= 256) remove(temporary.values().next().value!);
        let value: PushTarget | undefined;
        slot = {
          deviceId,
          isActive,
          read: () => value,
          async save(next, expected) {
            if (!expected || expected === value) value = next;
          },
        };
        slots.set(session, slot);
        temporary.add(session);
      }
      if (slot.deviceId !== deviceId) throw new ApplicationError('forbidden', 'Device mismatch');
      const previous = slot.read();
      const next = { scope: pushScope(ctx), registration };
      const same = JSON.stringify(previous) === JSON.stringify(next);
      if (!same) await slot.save(next);
      trace(same ? 'refreshed' : 'registered', {
        device: digest(deviceId).slice(0, 12),
        provider: 'apns',
        version: 'v' in registration ? registration.v : 1,
        traceId: randomUUID(),
      });
    },
    async forgetSession(session: string) {
      const slot = slots.get(session);
      if (!slot) return;
      await slot.save(undefined);
      if (temporary.has(session)) remove(session);
      trace('removed', { device: digest(slot.deviceId).slice(0, 12) });
    },
    forgetDevice(deviceId: string) {
      for (const [session, slot] of slots) if (slot.deviceId === deviceId) remove(session);
      trace('revoked', { device: digest(deviceId).slice(0, 12) });
    },
    test,
    async prepare(ctx: RequestContext, devices: string[]) {
      const available = candidates(ctx, devices);
      const active = await Promise.allSettled(available.map(({ slot }) => slot.isActive()));
      return async (notice: MobileNotice, selected: string[], id: string) => {
        const tokens = new Set<string>(),
          installs = new Set<string>();
        const results = await Promise.allSettled(
          available.map(async ({ session, slot, target }, i) => {
            const verified = active[i]!;
            if (
              verified.status === 'rejected' ||
              !verified.value ||
              !selected.includes(slot.deviceId) ||
              !current(session, slot, target)
            )
              return;
            const reg = target.registration;
            if ('v' in reg && reg.kinds && !reg.kinds.includes(notice.kind)) {
              trace('muted_on_device', {
                source: notice.kind,
                traceId: id,
                device: digest(slot.deviceId).slice(0, 12),
              });
              return;
            }
            const install = 'v' in reg ? reg.appId + '/' + reg.installationId : reg.token;
            if (tokens.has(reg.token) || installs.has(install)) return;
            tokens.add(reg.token);
            installs.add(install);
            await send(session, slot, target, notice.kind, id);
          }),
        );
        if (!tokens.size) trace('no_eligible_device', { source: notice.kind, traceId: id });
        if (results.some((r) => r.status === 'rejected'))
          throw new ApplicationError('unknown_outcome', 'One or more deliveries unconfirmed');
      };
    },
  };
}
