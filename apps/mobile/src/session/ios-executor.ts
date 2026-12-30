import type {
  DeviceGrantSource,
  ScreenPreview,
  ScreenVideoPreview,
  ScreenVideoCodec,
} from '@hi-harness/contracts';
import type { PreviewChannel } from '@hi-harness/secure-transport/client';
import type { MobileAuthenticatedTransport } from '../transport/direct-tls-core';

type Message = Record<string, unknown>;
export type PreviewSettings = {
  priority: 'speed' | 'quality';
  resolution: ScreenPreview['currentResolution'];
  quality: ScreenPreview['currentQuality'];
  colorMode: ScreenPreview['currentColor'];
  intervalMs: ScreenPreview['intervalMs'];
  adaptive: boolean;
};
export const defaultPreview: PreviewSettings = {
  priority: 'speed',
  resolution: 720,
  quality: 'balanced',
  colorMode: 'color',
  intervalMs: 1000,
  adaptive: true,
};
type PreviewSample = Omit<ScreenPreview, 'image'> & {
  data?: string | Uint8Array;
  video?: Omit<ScreenVideoPreview['video'], 'data'>;
};
type HardwareStatus = {
  selected: boolean;
  connected: boolean;
  ready: boolean;
  secure: boolean;
  touch: boolean;
  keyboard: boolean;
  estop: boolean;
  busy: boolean;
  peripheralName?: string;
  selectedId?: string;
  rssi?: number;
  lastCommandLatencyMs?: number;
  error?: string;
  scanning: boolean;
  devices: { id: string; name: string }[];
};
type SharingState = {
  enabled: boolean;
  status: 'running' | 'paused' | 'takeover' | 'stopped';
  revision: string;
  pending?: boolean;
  showPicker?: boolean;
  unavailable?: boolean;
  keepAwake?: boolean;
  preview?: PreviewSettings & { id: string };
  activityError?: string;
  hardwareErrorDetail?: string;
  hardware?: HardwareStatus;
};
type Geometry = {
  width: number;
  height: number;
  pointWidth: number;
  pointHeight: number;
  orientation: number;
};
type Observation = Geometry & { revision: string; windowId: number; runId: unknown };
type KeyboardAction = 'insert' | 'delete_backward' | 'newline';
type KeyboardStatus = {
  active: boolean;
  status: 'active' | 'unavailable' | 'full_access_required' | 'secure_field_hint';
  fullAccess?: boolean;
  lastHeartbeat?: number;
};
type KeyboardReply = {
  id?: string;
  status:
    | Exclude<KeyboardStatus['status'], 'active'>
    | 'delivered'
    | 'timeout'
    | 'busy'
    | 'cancelled'
    | 'delivery_unknown';
};

const captureSettings = new Map<string, [quality: number, shortEdge: number, grayscale: boolean]>([
  ['high', [0.6, 720, false]],
  ['medium', [0.35, 540, false]],
  ['low', [0.25, 480, false]],
  ['gray', [0.25, 480, true]],
]);

export interface IosComputerUse {
  sharingState(): SharingState;
  setBeta(enabled: boolean): void;
  setKeepAwake(enabled: boolean): Promise<void>;
  startSharing(): Promise<void>;
  sharingControl(action: 'pause' | 'resume' | 'stop' | 'takeover'): Promise<void>;
  scanHardware(): Promise<void>;
  selectHardware(identifier: string | null): Promise<void>;
  hardwareCommand(
    revision: string,
    command: Message,
  ): Promise<{ ok: boolean; error?: string; hardware?: HardwareStatus }>;
  controlSharingIfCurrent?(action: 'pause' | 'resume' | 'stop', revision: string): Promise<string>;
  captureFrame(
    revision: string,
    quality: number,
    shortEdge: number,
    grayscale: boolean,
  ): Promise<Geometry & { data: string | Uint8Array }>;
  cancelFrame(): void;
  setPreview(
    enabled: boolean,
    priority: PreviewSettings['priority'],
    resolution: PreviewSettings['resolution'],
    quality: PreviewSettings['quality'],
    intervalMs: PreviewSettings['intervalMs'],
    adaptive: boolean,
    colorMode: PreviewSettings['colorMode'],
  ): Promise<void>;
  capturePreview(
    revision: string,
    previewID: string,
  ): Promise<PreviewSample | { retryAfterMs: number }>;
  captureVideoPreview?(
    revision: string,
    previewID: string,
    codec: ScreenVideoCodec,
    forceKeyFrame: boolean,
  ): Promise<PreviewSample | { retryAfterMs: number }>;
  previewFeedback(seq: number, rtt: number, accepted: boolean, unchanged: boolean): Promise<number>;
  cancelPreview(): void;
  keyboardInputStatus(): Promise<KeyboardStatus>;
  injectText(
    text: string,
    options: { revision: string; action: KeyboardAction },
  ): Promise<KeyboardReply>;
  cancelKeyboardInput(): void;
  addListener(
    event: 'onSharingChange',
    listener: (event: { failed?: boolean }) => void,
  ): { remove(): void };
}

export function getIosComputerUse() {
  const native = globalThis.expo?.modules?.HhComputerUse as IosComputerUse | undefined;
  return native?.sharingState ? native : undefined;
}

const appId = 'ios.screen';
const actions = ['tap', 'long_press', 'swipe'];
const hardwareActions = [
  ...actions,
  'input_text',
  'click',
  'drag',
  'key',
  'consumer',
  'touch_down',
  'touch_move',
  'touch_up',
  'type_text',
  'estop',
  'hardware_status',
];
const keys = new Map(
  Object.entries({
    enter: 40,
    return: 40,
    escape: 41,
    backspace: 42,
    tab: 43,
    space: 44,
    home: 74,
    delete: 76,
    end: 77,
    right: 79,
    left: 80,
    down: 81,
    up: 82,
  }),
);
const invalid = { ok: false, error: 'invalid_action' };

function publicStatus(status?: HardwareStatus) {
  if (!status) return;
  // Never include peripheral identifiers or nearby devices in a remote receipt.
  const { selectedId, devices, scanning, ...quality } = status;
  return quality;
}

function coordinates(x: unknown, y: unknown, screen: Geometry) {
  if (
    typeof x !== 'number' ||
    !(x >= 0 && x < screen.width) ||
    typeof y !== 'number' ||
    !(y >= 0 && y < screen.height)
  )
    return;
  // The native encoder has already rotated the JPEG into display orientation.
  return { x: x / screen.width, y: y / screen.height };
}

function validFields(action: Message, ...extra: string[]) {
  const fields = ['type', 'runId', 'windowId', 'appId', ...extra];
  return Object.keys(action).every((key) => fields.includes(key));
}

function prepare(action: Message, screen: Observation, hardware: boolean) {
  const type = action.type === 'click' ? 'tap' : action.type === 'drag' ? 'swipe' : action.type;
  const valid = (...extra: string[]) => validFields(action, ...extra);
  const receipt = { type, windowId: screen.windowId };
  const point = (value: number) => Math.round(value * 10000);
  if (hardware && type === 'consumer') {
    const { usage } = action;
    if (
      !valid('usage') ||
      typeof usage !== 'string' ||
      !['vol_up', 'vol_down', 'power', 'lock'].includes(usage)
    )
      return invalid;
    return { receipt, command: { cmd: type, usage } };
  }
  if (hardware && type === 'key') {
    if (
      !valid('key', 'keycode', 'modifiers') ||
      (action.key !== undefined && action.keycode !== undefined)
    )
      return invalid;
    if (typeof action.key === 'string' && action.key.toLowerCase() === 'screenshot') {
      if (!valid('key')) return invalid;
      return { receipt, command: { cmd: type, keycode: 32, modifiers: 10 } };
    }
    const keycode =
      typeof action.key === 'string'
        ? keys.get(action.key.toLowerCase())
        : (action.keycode ?? action.key);
    const modifiers = action.modifiers === undefined ? 0 : action.modifiers;
    if (
      typeof keycode !== 'number' ||
      !Number.isInteger(keycode) ||
      keycode < 4 ||
      keycode > 101 ||
      typeof modifiers !== 'number' ||
      !Number.isInteger(modifiers) ||
      modifiers < 0 ||
      modifiers > 255
    )
      return invalid;
    return { receipt, command: { cmd: type, keycode, modifiers } };
  }
  if (hardware && (type === 'touch_down' || type === 'touch_move' || type === 'touch_up')) {
    if (type === 'touch_up' && valid()) return { receipt, command: { cmd: type } };
    const at = coordinates(action.x, action.y, screen);
    if (!valid('x', 'y') || !at) return invalid;
    return { receipt, command: { cmd: type, x: point(at.x), y: point(at.y) } };
  }
  const swipe = type === 'swipe';
  if (type !== 'tap' && type !== 'long_press' && !swipe) return invalid;
  if (
    swipe
      ? !validFields(action, 'fromX', 'fromY', 'toX', 'toY', 'durationMs')
      : !validFields(action, 'x', 'y', ...(type === 'long_press' ? ['durationMs'] : []))
  )
    return invalid;
  const from = swipe
    ? coordinates(action.fromX, action.fromY, screen)
    : coordinates(action.x, action.y, screen);
  const to = swipe ? coordinates(action.toX, action.toY, screen) : from;
  const durationMs =
    action.durationMs === undefined
      ? swipe
        ? 350
        : type === 'long_press'
          ? 650
          : 90
      : action.durationMs;
  if (
    !from ||
    !to ||
    typeof durationMs !== 'number' ||
    !Number.isInteger(durationMs) ||
    durationMs < (type === 'long_press' ? 500 : swipe ? 100 : 50) ||
    durationMs > 2000
  )
    return invalid;
  if (hardware) {
    const command = swipe
      ? {
          cmd: type,
          x1: point(from.x),
          y1: point(from.y),
          x2: point(to.x),
          y2: point(to.y),
          durationMs,
        }
      : {
          cmd: type,
          x: point(from.x),
          y: point(from.y),
          ...(type === 'tap' ? { holdMs: durationMs } : { durationMs }),
        };
    return { receipt: { ...receipt, durationMs }, command };
  }
  const steps = swipe ? 8 : 1;
  const trajectory = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const eased = t * t * (3 - 2 * t);
    const x = from.x + (to.x - from.x) * eased;
    const y = from.y + (to.y - from.y) * eased;
    return {
      ms: Math.round(durationMs * t),
      x,
      y,
      pointX: x * screen.pointWidth,
      pointY: y * screen.pointHeight,
    };
  });
  return { receipt: { ...receipt, durationMs, trajectory }, command: undefined };
}

function blocked(state: SharingState) {
  return {
    ok: false,
    status: state.status,
    error: state.status === 'takeover' ? 'manual_control' : state.status,
  };
}

// A preview has one credit. Never queue video behind an unacknowledged JPEG or reuse an action frame.
function livePreview(native: IosComputerUse, channel: PreviewChannel) {
  let key: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let highest = 0;

  function stop() {
    if (!key) return;
    key = undefined;
    if (timer !== undefined) clearTimeout(timer);
    native.cancelPreview();
    channel.end();
  }

  function update(state: SharingState) {
    const { revision, preview } = state;
    if (!state.enabled || state.status !== 'running' || !preview) return stop();
    const current = revision + '/' + preview.id;
    if (key === current) return;
    stop();
    key = current;
    const capture = async () => {
      if (key !== current) return;
      let delay = 500;
      try {
        const request = channel.video;
        const sample =
          request && native.captureVideoPreview
            ? await native.captureVideoPreview(
                revision,
                preview.id,
                request.codec,
                request.forceKeyFrame,
              )
            : await native.capturePreview(revision, preview.id);
        if (key !== current) return;
        const now = native.sharingState();
        if (
          !now.enabled ||
          now.status !== 'running' ||
          now.revision !== revision ||
          now.preview?.id !== preview.id
        )
          return stop();
        if ('retryAfterMs' in sample) {
          delay = sample.retryAfterMs;
          return;
        }
        const { data, video, ...metadata } = sample;
        const { frameSeq, capturedAt, ttlMs, unchanged } = metadata;
        const start = Date.now();
        let accepted = false;
        if (frameSeq > highest && capturedAt + ttlMs > Date.now()) {
          highest = frameSeq;
          if (unchanged) accepted = await channel.send({ ...metadata, unchanged: true });
          else if (video && data instanceof Uint8Array) {
            accepted = await channel.send({
              ...metadata,
              unchanged: false,
              video: { ...video, data },
            });
          } else if (data && !video)
            accepted = await channel.send({
              ...metadata,
              unchanged: false,
              image: { mimeType: 'image/jpeg', data },
            });
          if (accepted && request && (video?.keyFrame || (!video && !unchanged)))
            request.forceKeyFrame = false;
        }
        if (key !== current) return;
        const rtt = Math.max(0, Date.now() - start);
        delay = await native.previewFeedback(frameSeq, rtt, accepted, unchanged);
      } catch {
        // A higher-priority screenshot, missing sample or memory guard can preempt this capture.
        if (key === current) native.cancelPreview();
      } finally {
        if (key === current) timer = setTimeout(capture, delay);
      }
    };
    void capture();
  }
  return { update, stop };
}

export function attachIosExecutor(
  transport: MobileAuthenticatedTransport,
  source: DeviceGrantSource | undefined,
  name: string,
  module = getIosComputerUse(),
) {
  const { openExecutor } = transport;
  if (source !== 'pairing' || !openExecutor || !module || module.sharingState().unavailable) return;
  const native = module;
  // Scope opt-in and consent to the current paired session, including account and agent changes.
  native.setBeta(false);
  let screen: Observation | undefined;
  let capture: AbortSignal | undefined;
  let sequence = 0;
  let stream: { close(): void } | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let disposed = false;
  let enabled = false;
  let remotePause: string | undefined;
  let typing: (() => void) | undefined;
  let preview: ReturnType<typeof livePreview> | undefined;
  let touching = false;
  let inFlight = 0;
  let stopping: Promise<Message> | undefined;
  let unconfirmed = false;

  function interrupt() {
    touching = false;
    capture = undefined;
    screen = undefined;
    if (stopping) return stopping;
    unconfirmed = true;
    stopping = native
      .hardwareCommand('', { cmd: 'estop' })
      .then(
        (reply) => {
          unconfirmed = !reply.ok;
          return {
            ok: reply.ok,
            ...(!reply.ok && { error: 'stop_unconfirmed' }),
            hardware: publicStatus(reply.hardware),
          };
        },
        () => ({ ok: false, error: 'stop_unconfirmed' }),
      )
      .finally(() => {
        stopping = undefined;
      });
    return stopping;
  }

  function reset() {
    if (touching || inFlight > 0) interrupt();
    screen = undefined;
    capture = undefined;
    native.cancelFrame();
    typing?.();
  }

  async function input(
    request: Message,
    target: Observation,
    signal: AbortSignal,
  ): Promise<Message> {
    const { action = 'insert', text = '' } = request;
    if (
      !validFields(request, 'action', 'text') ||
      (action !== 'insert' && action !== 'delete_backward' && action !== 'newline') ||
      typeof text !== 'string' ||
      (action === 'insert' ? !text.length || text.length > 1000 : text.length !== 0)
    )
      return invalid;
    if (typing || inFlight) return { ok: false, error: 'busy' };
    const receipt = {
      type: 'input_text',
      action,
      windowId: target.windowId,
      characterCount: Array.from(text).length,
      loopback: false,
    };
    const cancel = () => {
      if (typing !== cancel) return;
      typing = undefined;
      native.cancelKeyboardInput();
    };
    signal.addEventListener('abort', cancel);
    typing = cancel;
    try {
      const { status, id } = await native.injectText(text, { action, revision: target.revision });
      if (status === 'delivered' && id) return { ...receipt, ok: true, id, performed: true };
      if (signal.aborted || disposed || !enabled) return { ok: false, error: 'cancelled' };
      const now = native.sharingState();
      if (!now.enabled || now.status !== 'running') return blocked(now);
      if (now.revision !== target.revision) return { ok: false, error: 'observe_again' };
      // A concurrent screenshot may replace the observation without cancelling input.
      if (typing !== cancel) return { ok: false, error: 'cancelled' };
      const unavailable = status === 'unavailable' || status === 'full_access_required';
      const ascii = /^[\x20-\x7e]+$/.test(text);
      const hid = now.hardware;
      // type_text is the existing explicit HID entry point, including Cmd+V.
      // Never replay an in-flight, timed-out, secure or ambiguous keyboard request.
      if (
        unavailable &&
        action === 'insert' &&
        hid?.selected &&
        (ascii || request.type === 'type_text')
      ) {
        const cmd = /^[\x20-\x7e\t\r\n]+$/.test(text) ? 'type_ascii' : 'paste';
        return await dispatchHid(target.revision, { cmd, text }, receipt, signal);
      }
      return {
        ...receipt,
        ok: false,
        error: status === 'delivered' ? 'delivery_unknown' : status,
        ...(id && { id }),
        ...((unavailable || status === 'secure_field_hint' || status === 'timeout') && {
          performed: false,
        }),
        ...(unavailable && action === 'insert' && ascii && { fallback: 'type_ascii' }),
      };
    } catch {
      return { ok: false, error: 'delivery_unknown' };
    } finally {
      if (typing === cancel) typing = undefined;
      signal.removeEventListener('abort', cancel);
    }
  }

  async function onRequest(action: Message, signal: AbortSignal): Promise<Message> {
    const before = native.sharingState();
    const { status, revision, hardware } = before;
    const canResume = status === 'paused' && remotePause === revision;
    if (action.type === 'status' || action.type === 'hardware_status') {
      const live =
        action.type === 'hardware_status' && hardware?.connected && !inFlight
          ? await native.hardwareCommand(revision, { cmd: 'status' })
          : undefined;
      const keyboard = await native.keyboardInputStatus();
      return {
        ok: !live || live.ok || live.error === 'busy',
        ...(live?.error && live.error !== 'busy' ? { error: live.error } : {}),
        status,
        revision,
        manual: status === 'takeover',
        paused: status === 'paused',
        canResume,
        keyboard,
        hardware: publicStatus(live?.hardware ?? hardware),
        capabilities: {
          observe: true,
          sharingControl: !!native.controlSharingIfCurrent,
          ...(hardware?.selected
            ? { visualOnly: false, hardware: hardwareActions }
            : { visualOnly: !keyboard.active || status !== 'running', loopback: actions }),
        },
        preview: {
          supported: !!preview,
          enabled: !!preview && !!before.preview && status === 'running',
          settings: before.preview ?? null,
        },
      };
    }
    if (action.type === 'release') {
      remotePause = undefined;
      reset();
      // Do not give the next owner a successful release before a live touch has stopped.
      if (stopping || unconfirmed) return interrupt();
      return { ok: true };
    }
    if (disposed || !enabled || !before.enabled) return blocked(before);
    if (action.type === 'estop' && hardware?.selected) {
      typing?.();
      return interrupt();
    }
    if (signal.aborted) return { ok: false, error: 'cancelled' };
    const { type } = action;
    if (type === 'pause' || type === 'stop' || type === 'resume') {
      if (Object.keys(action).length !== 1 || !native.controlSharingIfCurrent) return invalid;
      // The Mac may only undo its own pause. Consent, local pauses and takeover stay on iPhone.
      if (status === 'stopped' || status === 'takeover') return blocked(before);
      if (type === 'resume' && !canResume) return blocked(before);
      if (type === 'pause' && status !== 'running') return blocked(before);
      reset();
      let updated: string;
      try {
        updated = await native.controlSharingIfCurrent(type, revision);
      } catch {
        return { ok: false, error: 'sharing_control_failed', status: native.sharingState().status };
      }
      const now = native.sharingState();
      const expected = type === 'pause' ? 'paused' : type === 'resume' ? 'running' : 'stopped';
      if (
        disposed ||
        !enabled ||
        !now.enabled ||
        now.status !== expected ||
        now.revision !== updated
      )
        return blocked(now);
      remotePause = type === 'pause' ? updated : undefined;
      return { ok: true, status: now.status };
    }
    if (status !== 'running') return blocked(before);
    if (action.runId !== undefined && (typeof action.runId !== 'string' || !action.runId))
      return invalid;
    const targeted = action.appId !== undefined || action.windowId !== undefined;
    if (targeted && (action.appId !== appId || !screen || action.windowId !== screen.windowId))
      return invalid;
    if (action.type === 'observe' || action.type === 'screenshot') {
      if (
        !Object.keys(action).every((k) =>
          ['type', 'appId', 'windowId', 'runId', 'quality'].includes(k),
        )
      )
        return invalid;
      const settings: [number, number, boolean] | undefined =
        action.quality === undefined
          ? [0.34, 720, false]
          : typeof action.quality === 'string'
            ? captureSettings.get(action.quality)
            : undefined;
      if (!settings) return invalid;
      // Keep the previous observation usable for controls while a fresh JPEG is pending.
      capture = signal;
      const cancel = () => {
        if (capture !== signal) return;
        capture = undefined;
        screen = undefined;
        native.cancelFrame();
      };
      signal.addEventListener('abort', cancel);
      try {
        const result = await native.captureFrame(revision, ...settings).catch(() => undefined);
        const now = native.sharingState();
        if (signal.aborted || disposed || !enabled) return { ok: false, error: 'cancelled' };
        if (!now.enabled || now.status !== 'running') return blocked(now);
        if (capture !== signal || !result || revision !== now.revision)
          return { ok: false, error: 'observe_again' };
        const { data, ...geometry } = result;
        const windowId = ++sequence;
        screen = { ...geometry, windowId, revision, runId: action.runId };
        return {
          ok: true,
          appId,
          windowId,
          revision,
          ...geometry,
          tree: '',
          image: { mimeType: 'image/jpeg', data },
        };
      } finally {
        if (capture === signal) capture = undefined;
        signal.removeEventListener('abort', cancel);
      }
    }
    if (!screen || screen.revision !== revision || screen.runId !== action.runId)
      return { ok: false, error: 'observe_again' };
    if (hardware?.selected && (stopping || unconfirmed || hardware.estop))
      return { ok: false, error: 'locked', performed: false };
    if (type === 'input_text' || type === 'type' || type === 'type_text')
      return input(action, screen, signal);
    if (typing) return { ok: false, error: 'busy' };
    const prepared = prepare(action, screen, !!hardware?.selected);
    if (!('receipt' in prepared)) return invalid;
    const { command, receipt } = prepared;
    if (!hardware?.selected) return { ...receipt, ok: true, loopback: true, performed: false };
    if (!command) return invalid;
    return dispatchHid(revision, command, receipt, signal);
  }

  async function dispatchHid(
    revision: string,
    command: Message,
    receipt: Message,
    signal: AbortSignal,
  ) {
    const { hardware } = native.sharingState();
    if (!hardware?.selected || !hardware.connected || !hardware.secure || hardware.estop)
      return { ok: false, error: hardware?.estop ? 'locked' : 'disconnected', performed: false };
    signal.addEventListener('abort', interrupt);
    inFlight++;
    try {
      const reply = await native.hardwareCommand(revision, command);
      if (signal.aborted || disposed || !enabled) return { ok: false, error: 'cancelled' };
      const now = native.sharingState();
      if (!now.enabled || now.status !== 'running') return blocked(now);
      if (revision !== now.revision) return { ok: false, error: 'observe_again' };
      if (reply.ok) touching = command.cmd === 'touch_down' || command.cmd === 'touch_move';
      return {
        ...receipt,
        ...reply,
        performed: reply.ok,
        loopback: false,
        hardware: publicStatus(reply.hardware),
      };
    } finally {
      inFlight--;
      signal.removeEventListener('abort', interrupt);
    }
  }

  const connect = () => {
    retry = undefined;
    if (disposed || !enabled || stream) return;
    stream = openExecutor({
      adapter: 'hi-cua',
      platform: 'ios',
      multiplex: true,
      binaryScreen: true,
      videoPreview: !!native.captureVideoPreview,
      name,
      onRequest,
      onPreviewReady(channel) {
        if (disposed || !enabled) return;
        preview = livePreview(native, channel);
        preview.update(native.sharingState());
      },
      onReady() {
        delay = 1000;
      },
      onClose(retryable = true) {
        remotePause = undefined;
        preview?.stop();
        preview = undefined;
        reset();
        stream = undefined;
        if (disposed || !enabled) return;
        if (!retryable) {
          native.setBeta(false);
          return;
        }
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 60_000);
      },
    });
  };
  const disconnect = () => {
    enabled = false;
    remotePause = undefined;
    preview?.stop();
    preview = undefined;
    if (retry !== undefined) clearTimeout(retry);
    retry = undefined;
    stream?.close();
    stream = undefined;
    reset();
  };
  const listener = native.addListener('onSharingChange', () => {
    const state = native.sharingState();
    preview?.update(state);
    if (state.status !== 'running' || state.hardware?.estop || !state.hardware?.connected) {
      touching = false;
      if (state.hardware?.selected) {
        screen = undefined;
        typing?.();
      }
    }
    if (screen && screen.revision !== state.revision) screen = undefined;
    if (enabled === state.enabled || disposed) return;
    enabled = state.enabled;
    if (enabled) connect();
    else disconnect();
  });
  return () => {
    disposed = true;
    disconnect();
    native.setBeta(false);
    listener.remove();
  };
}
