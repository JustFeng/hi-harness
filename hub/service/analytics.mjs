import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const HOUR = 3600000;
const hourStart = (ts) => Math.floor(ts / HOUR) * HOUR;
const iso = (ts) => new Date(ts).toISOString();
const validId = (id) => typeof id === 'string' && /^[a-f0-9]{16,64}$/i.test(id);
const counts = () => ({ rpcCount: 0, streamOpens: 0, bytesRelayed: 0 });

// Return only fixed labels. Never retain raw User-Agent text.
export function uaHint(ua = '') {
  if (/CFNetwork|Darwin\//i.test(ua)) return 'iOS App';
  const os = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Macintosh/i.test(ua)
          ? 'Mac'
          : /Windows/i.test(ua)
            ? 'Windows'
            : /Linux/i.test(ua)
              ? 'Linux'
              : '';
  const browser = /MicroMessenger/i.test(ua)
    ? 'WeChat'
    : /DingTalk/i.test(ua)
      ? 'DingTalk'
      : /Edg/i.test(ua)
        ? 'Edge'
        : /Firefox|FxiOS/i.test(ua)
          ? 'Firefox'
          : /Chrome|CriOS/i.test(ua)
            ? 'Chrome'
            : /Safari/i.test(ua)
              ? 'Safari'
              : '';
  return [os, browser].filter(Boolean).join(' · ') || undefined;
}

export async function createAnalytics({
  logHours = 24,
  logRetention,
  dataDir,
  statsFile,
  seenDevices,
  now = Date.now,
}) {
  if (logRetention !== undefined) {
    const units = /^(\d+)([hd])$/i.exec(logRetention);
    if (!units) throw new Error('Expected log retention in hours or days');
    logHours = Number(units[1]) * (units[2].toLowerCase() === 'd' ? 24 : 1);
  }
  if (!Number.isFinite(logHours) || logHours <= 0) throw new Error('Invalid log hours');
  const recentFile = dataDir ? join(dataDir, 'recent-events.json') : undefined;
  if (dataDir) {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    statsFile ||= join(dataDir, 'hourly-analytics.json');
  }
  const recent = new Map();
  const buckets = new Map();
  let sequence = 0,
    timer,
    writing = Promise.resolve();
  let expiry;
  function armExpiry() {
    if (expiry || !recent.size) return;
    const first = recent.values().next().value;
    const wait = Math.max(1, first.time + logHours * HOUR - now() + 1);
    expiry = setTimeout(
      () => {
        expiry = undefined;
        prune(now());
        if (recentFile) schedule();
        armExpiry();
      },
      Math.min(wait, 2147483647),
    ).unref();
  }
  function prune(ts) {
    for (const [id, event] of recent) {
      if (recent.size <= 5000 && event.time >= ts - logHours * HOUR) break;
      recent.delete(id);
    }
  }
  if (statsFile) {
    try {
      const saved = JSON.parse(await readFile(statsFile, 'utf8'));
      for (const [hour, b] of saved.hours)
        buckets.set(hour, { ...b, hosts: new Set(b.hosts), devices: new Map(b.devices) });
      for (const d of saved.devices)
        if (validId(d.deviceId) && validId(d.hostId))
          seenDevices.set(d.deviceId, { ...d, onlineStreams: 0 });
      prune(now());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (recentFile) {
    try {
      for (const event of JSON.parse(await readFile(recentFile, 'utf8')))
        recent.set(++sequence, { time: Date.parse(event.ts), event });
      prune(now());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  async function save() {
    prune(now());
    const hours = [...buckets].map(([hour, b]) => [
      hour,
      { ...b, hosts: [...b.hosts], devices: [...b.devices] },
    ]);
    await atomic(statsFile, { hours, devices: [...seenDevices.values()] });
    if (recentFile)
      await atomic(
        recentFile,
        [...recent.values()].map((r) => r.event),
      );
  }
  async function atomic(file, value) {
    const temp = file + '.' + randomUUID();
    const data = JSON.stringify(value);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }
  function schedule() {
    if (statsFile && !timer)
      timer = setTimeout(() => {
        timer = undefined;
        writing = writing.then(save).catch(() => console.error('Failed to save Hub statistics'));
      }, 1000).unref();
  }
  function record(kind, hostId, id, bytes = 0, hint) {
    const time = now(),
      hour = hourStart(time);
    const deviceId = validId(id) ? id : undefined;
    const device = seenDevices.get(deviceId);
    if (device) {
      device.lastSeenAt = time;
      if (hint) device.uaHint = hint;
    }
    const uaHint = hint ?? device?.uaHint;
    const ts = iso(time);
    const bucket = buckets.get(hour) ?? { ...counts(), hosts: new Set(), devices: new Map() };
    buckets.set(hour, bucket);
    bucket.hosts.add(hostId);
    function add(row) {
      row.bytesRelayed += bytes;
      if (kind === 'rpc') row.rpcCount++;
      if (kind === 'stream_open') row.streamOpens++;
    }
    add(bucket);
    if (deviceId) {
      const row = bucket.devices.get(deviceId) ?? counts();
      add(row);
      bucket.devices.set(deviceId, { ...row, lastSeenAt: ts, uaHint });
    }
    // Stream frames and RPC responses contribute bytes without creating extra events.
    if (kind)
      recent.set(++sequence, { time, event: { ts, kind, hostId, deviceId, uaHint, bytes } });
    prune(time);
    armExpiry();
    schedule();
  }

  function summary(time, days, id) {
    const DAY = 24 * HOUR;
    const midnight = (t) => Math.floor(t / DAY) * DAY;
    const today = midnight(time);
    const daily = new Set(),
      weekly = new Set(),
      hosts = new Set();
    const heatmap = [];
    for (let i = Math.max(days, 7) - 1; i >= 0; i--) {
      const start = today - i * DAY;
      const hours = [];
      for (let hour = 0; hour < 24; hour++) {
        const bucket = buckets.get(start + hour * HOUR);
        const row = id ? bucket?.devices.get(id) : bucket;
        if (row) {
          for (const key of id ? [id] : bucket.devices.keys()) {
            if (i === 0) daily.add(key);
            if (i < 7) weekly.add(key);
          }
          if (i === 0)
            for (const host of id ? [seenDevices.get(id)?.hostId] : bucket.hosts)
              if (host) hosts.add(host);
        }
        const { rpcCount, streamOpens, bytesRelayed } = row ?? counts();
        hours.push({
          hour,
          rpcCount,
          streamOpens,
          bytesRelayed,
          activeDevices: row ? (id ? 1 : bucket.devices.size) : 0,
        });
      }
      if (i < days) heatmap.push({ day: iso(start).slice(0, 10), hours });
    }
    function retention(offset) {
      let eligible = 0,
        returned = 0;
      for (const d of seenDevices.values()) {
        if (id && id !== d.deviceId) continue;
        const target = midnight(d.firstSeenAt) + offset * DAY;
        if (target > today) continue;
        eligible++;
        if (d.lastSeenAt < target) continue;
        for (let h = 0; h < 24; h++)
          if (buckets.get(target + h * HOUR)?.devices.has(d.deviceId)) {
            returned++;
            break;
          }
      }
      return eligible ? returned / eligible : null;
    }
    return {
      ok: true,
      todayActiveDevices: daily.size,
      active7dDevices: weekly.size,
      activeHostsToday: hosts.size,
      d1Retention: retention(1),
      d7Retention: retention(7),
      heatmap,
    };
  }
  function query(type, params) {
    const hours = Number(params.get('hours') ?? (type === 'recent' ? logHours : 24)),
      limit = Number(params.get('limit') ?? 200),
      id = params.get('deviceId');
    if (
      !(hours > 0 && Number.isFinite(hours)) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 5000 ||
      (id !== null && !validId(id))
    )
      return { error: 'invalid_query' };
    const time = now();
    prune(time);
    if (type === 'summary') {
      const days = Number(params.get('days') ?? 7);
      if (!Number.isInteger(days) || days < 1 || days > 365) return { error: 'invalid_days' };
      return summary(time, days, id);
    }
    if (type === 'recent') {
      const events = [...recent.values()]
        .reverse()
        .filter((r) => r.time >= time - hours * HOUR && (!id || r.event.deviceId === id))
        .slice(0, limit)
        .map((r) => r.event);
      return { ok: true, events };
    }
    const rows = [];
    for (const [start, b] of buckets) {
      if (start <= hourStart(time) - hours * HOUR) continue;
      const hour = iso(start).replace('.000Z', 'Z');
      if (id) {
        if (b.devices.has(id)) rows.push({ hour, deviceId: id, ...b.devices.get(id) });
      } else {
        const { hosts, devices, ...totals } = b;
        rows.push({ hour, ...totals, uniqueHosts: hosts.size, uniqueDevices: devices.size });
      }
    }
    return { ok: true, hourly: rows };
  }
  armExpiry();
  return {
    logHours,
    record,
    query,
    async close() {
      clearTimeout(expiry);
      clearTimeout(timer);
      await writing;
      if (statsFile) await save();
    },
  };
}
