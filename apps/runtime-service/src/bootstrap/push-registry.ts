import { createHash, randomUUID } from 'node:crypto';
import {
  ApplicationError,
  dataScopeKey,
  mobileReminderDeviceLimit,
  type RequestContext,
  type MobileNotice,
  type PushRegistration,
} from '@hi-harness/contracts';

export type PushTarget = { scope: string; registration: PushRegistration };
export type PushSource = 'mac_test' | 'ios_test' | MobileNotice['kind'];
export type PushTrace = (event: string, fields: Record<string, string | number>) => void;
export type PushSigner = { publicKey: string; sign(message: string): string };
export interface PushProvider {
  (data: {
    signer: PushSigner;
    target: PushRegistration;
    binding: string;
    source: PushSource;
    traceId: string;
  }): Promise<number>;
  revoke?: (signer: PushSigner, binding: string, traceId: string) => Promise<number>;
}
type Slot = {
  signer: PushSigner;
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
// index for the current process. Only the paired host can sign for this slot.
export function createPushRegistry(
  provider: PushProvider | undefined,
  trace: PushTrace,
  onRegistration: (ctx: RequestContext, deviceId: string) => Promise<void>,
) {
  const slots = new Map<string, Slot>();

  function remove(session: string) {
    slots.delete(session);
  }
  function current(session: string, slot: Slot, target: PushTarget) {
    const current = slot.read();
    if (slots.get(session) !== slot || !current || current.scope !== target.scope) return false;
    const a = target.registration,
      b = current.registration;
    if (a.token !== b.token) return false;
    if ('v' in a && 'v' in b)
      return (
        a.installationId === b.installationId &&
        a.appId === b.appId &&
        a.phoneManaged === b.phoneManaged
      );
    return !('v' in a) && !('v' in b);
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
    if (!slot.signer) throw new ApplicationError('forbidden', 'Encrypted device pairing required');
    const binding = digest(slot.deviceId);
    const fields = { source, traceId, device: binding.slice(0, 12), provider: 'apns' };
    trace('dispatch', fields);
    let status: number;
    try {
      status = await provider({
        signer: slot.signer,
        target: target.registration,
        binding,
        source,
        traceId,
      });
    } catch {
      trace('unknown', fields);
      throw new ApplicationError('unknown_outcome', 'Could not confirm push acceptance');
    }
    trace('result', { ...fields, status });
    switch (status) {
      case 200:
        return 'accepted' as const;
      case 202:
        trace('muted_on_device', fields);
        return 'muted' as const;
      case 410:
        if (current(session, slot, target)) await slot.save(undefined, target);
        throw new ApplicationError('conflict', 'APNs rejected this device token');
      case 403:
        throw new ApplicationError(
          'forbidden',
          'Push authorization is no longer valid for this device',
        );
      case 429:
        throw new ApplicationError('rate_limited', 'Wait before sending another notification');
      default:
        throw new ApplicationError('unavailable', 'Push service did not confirm acceptance');
    }
  }
  async function notifyRevocation(slot: Slot) {
    if (!provider?.revoke) return;
    const traceId = randomUUID();
    const status = await provider
      .revoke(slot.signer, digest(slot.deviceId), traceId)
      .catch(() => 0);
    trace(status === 200 ? 'revocation_confirmed' : 'revocation_pending', {
      traceId,
      status,
      device: digest(slot.deviceId).slice(0, 12),
    });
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
      const delivery = await send(entry.session, entry.slot, entry.target, source, traceId);
      return { traceId, muted: delivery === 'muted' };
    }
    trace('no_registration', { source, traceId, device: digest(deviceId).slice(0, 12) });
    missing();
  }
  return {
    registeredDevices(ctx: RequestContext) {
      const devices = new Set<string>();
      const owner = pushScope(ctx);
      for (const slot of slots.values()) {
        if (slot.read()?.scope === owner) devices.add(slot.deviceId);
        if (devices.size === mobileReminderDeviceLimit) break;
      }
      return [...devices];
    },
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
    ) {
      if (!provider) unavailable();
      const slot = slots.get(session);
      if (!slot?.signer || slot.deviceId !== deviceId)
        throw new ApplicationError('forbidden', 'Encrypted device pairing required');
      const previous = slot.read();
      const next = { scope: pushScope(ctx), registration };
      const same = JSON.stringify(previous) === JSON.stringify(next);
      if (!same) await slot.save(next);
      if (previous?.scope !== next.scope && current(session, slot, next))
        await onRegistration(ctx, deviceId);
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
      await notifyRevocation(slot);

      trace('removed', { device: digest(slot.deviceId).slice(0, 12) });
    },
    async forgetDevice(deviceId: string) {
      for (const [session, slot] of slots)
        if (slot.deviceId === deviceId) {
          remove(session);
          await notifyRevocation(slot);
        }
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
            // The service filters after submission using the phone's current choice.
            // A concurrent snapshot change must not cancel the host's dispatch.
            const latest = slot.read();
            if (!latest) return;
            const reg = latest.registration;
            const install = 'v' in reg ? reg.appId + '/' + reg.installationId : reg.token;
            if (tokens.has(reg.token) || installs.has(install)) return;
            tokens.add(reg.token);
            installs.add(install);
            await send(session, slot, latest, notice.kind, id);
          }),
        );
        if (!tokens.size) trace('no_eligible_device', { source: notice.kind, traceId: id });
        if (results.some((r) => r.status === 'rejected'))
          throw new ApplicationError('unknown_outcome', 'One or more deliveries unconfirmed');
      };
    },
  };
}
