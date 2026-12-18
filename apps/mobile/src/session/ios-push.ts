import { mobileNoticeKinds, type MobileNoticeKind } from '@hi-harness/contracts';
import type { GatewayClient } from '@hi-harness/client-sdk';
import {
  deletePreference,
  loginId,
  readPreference,
  writePreference,
  type SavedRuntimeProfile,
} from '../storage/profiles';

type Registration =
  | { token: string; fingerprint: string; installationId?: string; appId?: string }
  | { failed: true };

interface NativePush {
  permission(prompt: boolean): Promise<'allowed' | 'denied' | 'unknown'>;
  register(): Promise<void>;
  authorize(host: string, device: string, token: string, kinds: MobileNoticeKind[]): Promise<void>;
  revoke(host: string, device: string): Promise<void>;
  addListener(event: 'registration', callback: (result: Registration) => void): { remove(): void };
  clearDelivered(deviceId: string): Promise<void>;
}

export function iosPushModule() {
  return globalThis.expo?.modules?.HhPush as NativePush | undefined;
}

// iOS permission is app-wide. Preferences are scoped to one login and device grant.
function preference(profile: SavedRuntimeProfile) {
  return 'ios-push:' + JSON.stringify([loginId(profile), profile.deviceId]);
}

export function forgetPush(profile: SavedRuntimeProfile) {
  const native = iosPushModule();
  if (!native) return;
  if ('hostId' in profile)
    void native
      .revoke(profile.hostSignPublic, profile.deviceId)
      .catch(() => console.warn('Unable to confirm removal of push authorization'));
  deletePreference(preference(profile));
  void native.clearDelivered(profile.deviceId).catch(() => {
    console.warn('Could not clear delivered notifications for this sign-in');
  });
}

export interface PushStatus {
  phase:
    | 'off'
    | 'disabling'
    | 'disableFailed'
    | 'needsPermission'
    | 'denied'
    | 'registering'
    | 'registrationFailed'
    | 'bindingFailed'
    | 'ready'
    | 'sending'
    | 'accepted'
    | 'sendFailed';
  fingerprint?: string;
}

export function createIosPush(
  native: NativePush,
  profile: SavedRuntimeProfile,
  gateway: Pick<GatewayClient, 'request'>,
  current: () => boolean,
  publish: (status: PushStatus) => void,
  onError: (error: unknown) => void,
) {
  const key = preference(profile);
  const paired = profile.transportKind === 'direct-e2ee' || profile.transportKind === 'hub';
  const kindKey = (kind: MobileNoticeKind) => key + ':' + kind;
  const kinds = () => mobileNoticeKinds.filter((kind) => readPreference(kindKey(kind)) !== '0');
  const enabled = () => {
    const saved = readPreference(key);
    return saved === '1' || (saved === null && paired);
  };
  const registeredKey = key + ':registered';
  const controller = new AbortController();
  const active = () => !controller.signal.aborted && current();
  let listener: { remove(): void } | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let latest: Extract<Registration, { token: string }> | undefined;
  let generation = 0;
  let disabling = false;
  let registering = false;
  let sending = false;
  let pending = Promise.resolve();

  function reset() {
    generation++;
    if (timeout !== undefined) clearTimeout(timeout);
    registering = false;
    listener?.remove();
    listener = undefined;
    latest = undefined;
  }

  function registrationFailed() {
    reset();
    if (active()) publish({ phase: 'registrationFailed' });
  }

  // Keep rotating tokens in order. A late response cannot replace a newer binding.
  function bind(registration: NonNullable<typeof latest>, test: boolean) {
    const { token, fingerprint, installationId, appId } = registration;
    const valid = () => active() && latest === registration;
    const { signal } = controller;
    pending = pending.then(async () => {
      try {
        if (!valid()) return;
        const selected = kinds();
        if ('hostId' in profile) {
          await native.authorize(profile.hostSignPublic, profile.deviceId, token, selected);
          if (!valid()) return;
        }
        const bound = await gateway.request<{ ok: boolean }>(
          'POST',
          '/v1/devices/push',
          appId && installationId
            ? { v: 2, provider: 'apns', token, appId, installationId, kinds: selected }
            : { token },
          signal,
        );
        if (!valid()) return;
        if (bound?.ok !== true) throw Error('Push registration failed');
        writePreference(registeredKey, '1');
        if (test) {
          const result = await gateway.request<{ accepted: boolean }>(
            'POST',
            '/v1/devices/push/test',
            {},
            signal,
          );
          if (result?.accepted !== true) throw Error('Push failed');
        }
        if (valid()) publish({ phase: test ? 'accepted' : 'ready', fingerprint });
      } catch (error) {
        if (!valid()) return;
        publish({ phase: test ? 'sendFailed' : 'bindingFailed', fingerprint });
        onError(error);
      } finally {
        if (test) sending = false;
      }
    });
  }

  function receive(result: Registration) {
    if (!active()) return;
    if ('failed' in result) return registrationFailed();
    if (timeout !== undefined) clearTimeout(timeout);
    registering = false;
    if (latest?.token === result.token) return;
    latest = result;
    publish({ phase: 'registering', fingerprint: result.fingerprint });
    bind(result, false);
  }

  // Serialize removal behind a pending token update. Never restore an old opt-in
  // just because the Runtime was offline when this phone opted out.
  async function removeRegistration() {
    const receipt =
      'hostId' in profile
        ? native.revoke(profile.hostSignPublic, profile.deviceId).then(
            () => true,
            () => false,
          )
        : Promise.resolve(true);
    const reply = await gateway.request<{ ok: boolean }>(
      'POST',
      '/v1/devices/push/disable',
      {},
      controller.signal,
    );
    if (reply?.ok !== true || !(await receipt)) throw Error('Could not remove push registration');
    if (active()) deletePreference(registeredKey);
  }

  function disable() {
    if (!active() || disabling) return;
    disabling = true;
    reset();
    void native
      .clearDelivered(profile.deviceId)
      .catch(() => console.warn('Could not clear delivered notifications'));
    writePreference(key, 'pending-disable');
    publish({ phase: 'disabling' });
    pending = pending.then(async () => {
      try {
        if (!active()) return;
        await removeRegistration();
        if (!active()) return;
        writePreference(key, '0');
        publish({ phase: 'off' });
      } catch (error) {
        if (active()) {
          publish({ phase: 'disableFailed' });
          onError(error);
        }
      } finally {
        disabling = false;
      }
    });
  }

  async function register(prompt: boolean) {
    if (!active() || registering || sending || disabling) return;
    const previous = readPreference(key);
    if (!prompt && previous === 'pending-disable') return disable();
    if (!prompt && !enabled()) {
      publish({ phase: 'off' });
      return;
    }
    if (prompt) writePreference(key, '1');
    reset();
    const attempt = generation;
    const isCurrent = () => active() && attempt === generation;
    registering = true;
    publish({ phase: 'registering' });
    try {
      const status = await native.permission(prompt);
      if (!isCurrent()) return;
      if (status !== 'allowed') {
        registering = false;
        publish({ phase: status === 'denied' ? 'denied' : 'needsPermission' });
        // Drop a previously bound address when iOS permission is revoked, but keep
        // the app preference so returning from Settings can restore it.
        if (readPreference(registeredKey) === '1') {
          pending = pending.then(async () => {
            if (!isCurrent()) return;
            try {
              await removeRegistration();
            } catch (error) {
              if (isCurrent()) onError(error);
            }
          });
        }
        return;
      }
      listener = native.addListener('registration', (result) => {
        if (isCurrent()) receive(result);
      });
      timeout = setTimeout(registrationFailed, 15_000);
      await native.register();
    } catch {
      if (isCurrent()) registrationFailed();
    }
  }

  return {
    register,
    kinds,
    setKind(kind: MobileNoticeKind, allowed: boolean) {
      if (!active() || disabling || sending || registering || !enabled()) return;
      writePreference(kindKey(kind), allowed ? '1' : '0');
      if (latest) {
        latest = { ...latest };
        publish({ phase: 'registering', fingerprint: latest.fingerprint });
        bind(latest, false);
      } else void register(false);
    },
    refresh() {
      if (
        !active() ||
        registering ||
        sending ||
        disabling ||
        (!enabled() && readPreference(key) !== 'pending-disable')
      )
        return;
      void register(false);
    },
    disable,
    sendTest() {
      if (!active() || !latest || registering || sending) return;
      sending = true;
      publish({ phase: 'sending', fingerprint: latest.fingerprint });
      // Bind a rotated token before asking the host to send a diagnostic.
      bind(latest, true);
    },
    stop() {
      controller.abort();
      reset();
    },
  };
}
