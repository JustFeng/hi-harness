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
  addListener(event: 'registration', callback: (result: Registration) => void): { remove(): void };
  clearDelivered(deviceId: string): Promise<void>;
}

export function iosPushModule() {
  return globalThis.expo?.modules?.HhPush as NativePush | undefined;
}

// iOS permission covers the entire app. Sending a token to a particular Runtime
// requires a separate, explicit opt-in for the authenticated device grant.
function preference(profile: SavedRuntimeProfile) {
  return 'ios-push:' + JSON.stringify([loginId(profile), profile.deviceId]);
}

export function forgetPush(profile: SavedRuntimeProfile) {
  const native = iosPushModule();
  if (!native) return;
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
        const bound = await gateway.request<{ ok: boolean }>(
          'POST',
          '/v1/devices/push',
          appId && installationId
            ? { v: 2, provider: 'apns', token, appId, installationId }
            : { token },
          signal,
        );
        if (!valid()) return;
        if (bound?.ok !== true) throw Error('Push registration failed');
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
  function disable() {
    if (!active() || disabling) return;
    disabling = true;
    reset();
    forgetPush(profile);
    writePreference(key, 'pending-disable');
    publish({ phase: 'disabling' });
    pending = pending.then(async () => {
      try {
        if (!active()) return;
        const reply = await gateway.request<{ ok: boolean }>(
          'POST',
          '/v1/devices/push/disable',
          {},
          controller.signal,
        );
        if (!active()) return;
        if (reply?.ok !== true) throw Error('Could not remove push registration');
        deletePreference(key);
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
    if (!prompt && previous !== '1') {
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
        publish({ phase: status === 'denied' ? 'denied' : 'off' });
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
    refresh() {
      if (!active() || registering || sending || disabling || !readPreference(key)) return;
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
