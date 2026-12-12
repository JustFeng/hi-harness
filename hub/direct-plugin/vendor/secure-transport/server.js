import { cleanLabel, acceptClientHello, generateIdentity, openEnvelope, openPairingRequest, publicIdentity, randomBytes, ReplayWindow, sealEnvelope, sealPairingAck, toBase64Url, } from './crypto.js';
const BLOCK_1H_MS = 60 * 60_000;
const BLOCK_24H_MS = 24 * 60 * 60_000;
const PAIR_TTL_MS = 3 * 60_000;
export async function createSecureHost({ storage, hostIdentity, dispatchRpc, openUpstreamSync, now = Date.now, }) {
    const identityFile = 'host-identity.json', devicesFile = 'trusted-devices.json';
    const saved = await storage?.read(identityFile);
    const identity = hostIdentity ?? (saved ? JSON.parse(saved) : await generateIdentity());
    if (storage && !saved)
        await storage.writePrivate(identityFile, JSON.stringify(identity));
    const trustedDevices = new Map();
    const devices = JSON.parse((await storage?.read(devicesFile)) ?? '[]');
    for (const device of devices)
        trustedDevices.set(device.deviceId, {
            ...device,
            deviceName: cleanLabel(device.deviceName) || 'Unknown Device',
            deviceModel: cleanLabel(device.deviceModel),
            alias: cleanLabel(device.alias),
        });
    let writing = Promise.resolve();
    function persistDevices() {
        const snapshot = JSON.stringify([...trustedDevices.values()]);
        const task = writing.then(() => storage?.writePrivate(devicesFile, snapshot));
        writing = task.catch(() => { });
        return task;
    }
    const pairCodes = new Map();
    const sessions = new Map();
    const activeStreamsByDevice = new Map();
    const failuresByIp = new Map();
    let stopped = false;
    function isIpBlocked(ip) {
        if (!ip)
            return false;
        const entry = failuresByIp.get(ip);
        if (!entry)
            return false;
        if (entry.blockedUntil && entry.blockedUntil > now())
            return true;
        if (now() - entry.lastAttemptAt >= BLOCK_24H_MS)
            failuresByIp.delete(ip);
        return false;
    }
    function recordFailure(ip) {
        if (!ip)
            return;
        if (failuresByIp.size >= 4096 && !failuresByIp.has(ip))
            failuresByIp.delete(failuresByIp.keys().next().value);
        const current = failuresByIp.get(ip) ?? { count: 0, blockedUntil: 0, lastAttemptAt: 0 };
        const count = current.count + 1;
        let blockedUntil = current.blockedUntil;
        if (count >= 5)
            blockedUntil = now() + BLOCK_24H_MS;
        else if (count >= 3)
            blockedUntil = now() + BLOCK_1H_MS;
        failuresByIp.set(ip, { count, blockedUntil, lastAttemptAt: now() });
    }
    function resetFailures(ip) {
        if (ip)
            failuresByIp.delete(ip);
    }
    function blockedList() {
        const t = now();
        const list = [];
        for (const [ip, entry] of failuresByIp.entries()) {
            if (entry.blockedUntil > t) {
                list.push({
                    ip,
                    failures: entry.count,
                    blockedUntil: new Date(entry.blockedUntil).toISOString(),
                });
            }
        }
        return list;
    }
    function unblockIp(ip) {
        return failuresByIp.delete(ip);
    }
    function createPairInvite({ relayUrl, directUrl, tlsFingerprintSha256, hostName, }) {
        const t = now();
        // Immediately invalidate any previously issued pairing codes on re-issue.
        pairCodes.clear();
        const pairCode = toBase64Url(randomBytes(24));
        const expiresAt = t + PAIR_TTL_MS;
        pairCodes.set(pairCode, { expiresAt });
        const cleanHostName = typeof hostName === 'string' ? hostName.trim().slice(0, 64) : '';
        return {
            v: 1,
            hostId: identity.id,
            hostName: cleanHostName || 'Runtime',
            hostSignPublic: identity.signPublic,
            hostDhPublic: identity.dhPublic,
            pairCode,
            expiresAt: new Date(expiresAt).toISOString(),
            ...(relayUrl ? { relayUrl } : {}),
            ...(directUrl ? { directUrl } : {}),
            ...(tlsFingerprintSha256 ? { tlsFingerprintSha256 } : {}),
        };
    }
    function clearPairInvites() {
        const cleared = pairCodes.size;
        pairCodes.clear();
        return cleared;
    }
    function listDevices() {
        return [...trustedDevices.values()].map((dev) => ({
            deviceId: dev.deviceId,
            deviceName: dev.deviceName,
            deviceModel: dev.deviceModel,
            alias: dev.alias,
            pairedAt: dev.pairedAt,
            lastSeenAt: dev.lastSeenAt ?? dev.pairedAt,
            online: (activeStreamsByDevice.get(dev.deviceId)?.size ?? 0) > 0,
        }));
    }
    async function updateDevice(deviceId, changes) {
        const device = trustedDevices.get(deviceId);
        if (!device)
            return false;
        const previous = {
            alias: device.alias,
            deviceName: device.deviceName,
            deviceModel: device.deviceModel,
        };
        Object.assign(device, changes);
        try {
            await persistDevices();
        }
        catch (error) {
            Object.assign(device, previous);
            throw error;
        }
        return listDevices().find((d) => d.deviceId === deviceId) ?? false;
    }
    async function updateProfile(deviceId, body) {
        const profile = body;
        if (typeof profile?.deviceName !== 'string' ||
            (profile.deviceModel !== undefined && typeof profile.deviceModel !== 'string'))
            throw Object.assign(new Error('invalid_device_profile'), { status: 400 });
        await updateDevice(deviceId, {
            deviceName: cleanLabel(profile.deviceName) || 'Unknown Device',
            ...(profile.deviceModel !== undefined
                ? { deviceModel: cleanLabel(profile.deviceModel) }
                : {}),
        });
        return { ok: true };
    }
    async function revokeDevice(deviceId) {
        const existed = trustedDevices.delete(deviceId);
        for (const [sid, session] of sessions.entries()) {
            if (session.deviceId === deviceId)
                sessions.delete(sid);
        }
        const closers = activeStreamsByDevice.get(deviceId);
        if (closers) {
            for (const close of [...closers])
                close();
            activeStreamsByDevice.delete(deviceId);
        }
        if (existed) {
            await persistDevices();
        }
        return existed;
    }
    /** Handle a single HTTP/Relay RPC envelope (pair_req | client_hello | rpc_req). */
    async function handleRpcEnvelope(envelope, clientIp = '') {
        if (stopped)
            return { status: 503, body: { error: 'closed' } };
        if (isIpBlocked(clientIp)) {
            return { status: 429, body: { error: 'ip_blocked' } };
        }
        if (envelope?.type === 'pair_req') {
            try {
                const req = await openPairingRequest({ hostIdentity: identity, envelope });
                const pending = pairCodes.get(req.pairCode);
                if (!pending || pending.expiresAt <= now()) {
                    pairCodes.delete(req.pairCode);
                    recordFailure(clientIp);
                    const ack = await sealPairingAck({
                        hostIdentity: identity,
                        clientEphPub: req.clientEphPub,
                        deviceId: req.deviceId,
                        ok: false,
                        error: 'invalid_or_expired_pair_code',
                    });
                    return { status: 200, body: ack };
                }
                pairCodes.delete(req.pairCode);
                resetFailures(clientIp);
                const ts = new Date(now()).toISOString();
                trustedDevices.set(req.deviceId, {
                    deviceId: req.deviceId,
                    signPublic: req.deviceSignPublic,
                    dhPublic: req.deviceDhPublic,
                    deviceName: req.deviceName,
                    deviceModel: req.deviceModel,
                    alias: trustedDevices.get(req.deviceId)?.alias ?? '',
                    pairedAt: ts,
                    lastSeenAt: ts,
                });
                try {
                    await persistDevices();
                }
                catch (error) {
                    trustedDevices.delete(req.deviceId);
                    throw error;
                }
                const ack = await sealPairingAck({
                    hostIdentity: identity,
                    clientEphPub: req.clientEphPub,
                    deviceId: req.deviceId,
                    ok: true,
                });
                return { status: 200, body: ack };
            }
            catch {
                recordFailure(clientIp);
                return { status: 400, body: { error: 'invalid_pairing_request' } };
            }
        }
        if (envelope?.type === 'client_hello') {
            const device = trustedDevices.get(envelope.deviceId);
            if (!device) {
                recordFailure(clientIp);
                return { status: 403, body: { error: 'untrusted_device' } };
            }
            try {
                const accepted = await acceptClientHello({
                    hostIdentity: identity,
                    trustedDevice: device,
                    clientHello: envelope,
                });
                if (stopped || trustedDevices.get(device.deviceId) !== device)
                    throw new Error('revoked');
                if (sessions.size >= 1024)
                    sessions.delete(sessions.keys().next().value);
                resetFailures(clientIp);
                device.lastSeenAt = new Date(now()).toISOString();
                sessions.set(accepted.sessionId, {
                    sessionId: accepted.sessionId,
                    deviceId: device.deviceId,
                    keys: accepted.keys,
                    replay: new ReplayWindow(64),
                    sendSeq: 0,
                });
                return { status: 200, body: accepted.serverHello };
            }
            catch {
                recordFailure(clientIp);
                return { status: 401, body: { error: 'handshake_failed' } };
            }
        }
        if (envelope?.type === 'rpc_req') {
            const session = sessions.get(envelope.sessionId);
            if (!session || !trustedDevices.has(session.deviceId)) {
                return { status: 401, body: { error: 'session_unknown' } };
            }
            let reqPayload;
            try {
                reqPayload = (await openEnvelope({
                    key: session.keys.c2sKey,
                    envelope,
                    expectedType: 'rpc_req',
                    expectedSessionId: envelope.sessionId,
                    expectedHostId: identity.id,
                    expectedDeviceId: session.deviceId,
                    expectedDirection: 'c2s',
                    replayWindow: session.replay,
                }));
            }
            catch (err) {
                return {
                    status: 400,
                    body: {
                        error: err instanceof Error && err.message === 'replay_detected'
                            ? 'replay_detected'
                            : 'invalid_envelope',
                    },
                };
            }
            let resPayload;
            try {
                if (sessions.get(session.sessionId) !== session)
                    throw new Error('revoked');
                const result = reqPayload.method === 'POST' && reqPayload.path === '/v1/client/device-profile'
                    ? await updateProfile(session.deviceId, reqPayload.body)
                    : await dispatchRpc({ ...reqPayload, deviceId: session.deviceId });
                resPayload = { ok: true, status: 200, body: result };
            }
            catch (err) {
                resPayload = {
                    ok: false,
                    status: err?.status ?? 500,
                    error: err instanceof Error ? err.message : 'rpc_failed',
                };
            }
            if (sessions.get(session.sessionId) !== session)
                return { status: 401, body: { error: 'session_unknown' } };
            const seq = ++session.sendSeq;
            const sealed = await sealEnvelope({
                key: session.keys.s2cKey,
                type: 'rpc_res',
                sessionId: envelope.sessionId,
                hostId: identity.id,
                deviceId: session.deviceId,
                direction: 's2c',
                seq,
                payload: { ...resPayload, requestSeq: envelope.seq },
            });
            return { status: 200, body: sealed };
        }
        return { status: 400, body: { error: 'unsupported_envelope_type' } };
    }
    /** Attach an E2EE sync stream (from either Direct WSS or Hub Relay WSS). */
    function attachSyncStream({ send, close, clientIp = '', }) {
        let streamSession;
        let upstream = null;
        let closed = false;
        const replay = new ReplayWindow(1);
        const cleanup = () => {
            if (closed)
                return;
            closed = true;
            try {
                upstream?.close();
            }
            catch { }
            upstream = null;
            if (streamSession) {
                const set = activeStreamsByDevice.get(streamSession.deviceId);
                set?.delete(cleanup);
                if (set?.size === 0)
                    activeStreamsByDevice.delete(streamSession.deviceId);
            }
            try {
                close();
            }
            catch { }
        };
        let sendQueue = Promise.resolve();
        const sendSealed = (payload) => {
            sendQueue = sendQueue
                .then(async () => {
                if (closed || !streamSession)
                    return;
                const seq = ++streamSession.sendSeq;
                const env = await sealEnvelope({
                    key: streamSession.keys.s2cKey,
                    type: 'sync_frame',
                    sessionId: streamSession.sessionId,
                    hostId: identity.id,
                    deviceId: streamSession.deviceId,
                    direction: 's2c',
                    seq,
                    payload,
                });
                if (!closed)
                    send(env);
            })
                .catch(() => cleanup());
            return sendQueue;
        };
        let recvQueue = Promise.resolve();
        const handleFrame = async (frame) => {
            if (closed)
                return;
            if (isIpBlocked(clientIp)) {
                send({ type: 'error', code: 'ip_blocked', message: 'Too many failed attempts' });
                cleanup();
                return;
            }
            if (!streamSession && frame?.type === 'client_hello') {
                const device = trustedDevices.get(frame.deviceId);
                if (!device) {
                    recordFailure(clientIp);
                    send({ type: 'error', code: 'untrusted_device', message: 'Device is not trusted' });
                    cleanup();
                    return;
                }
                try {
                    const accepted = await acceptClientHello({
                        hostIdentity: identity,
                        trustedDevice: device,
                        clientHello: frame,
                    });
                    if (stopped || closed || trustedDevices.get(device.deviceId) !== device)
                        return cleanup();
                    resetFailures(clientIp);
                    streamSession = {
                        replay,
                        sessionId: accepted.sessionId,
                        deviceId: device.deviceId,
                        keys: accepted.keys,
                        sendSeq: 0,
                    };
                    let set = activeStreamsByDevice.get(device.deviceId);
                    if (!set) {
                        set = new Set();
                        activeStreamsByDevice.set(device.deviceId, set);
                    }
                    set.add(cleanup);
                    send(accepted.serverHello);
                }
                catch {
                    recordFailure(clientIp);
                    send({ type: 'error', code: 'handshake_failed', message: 'Handshake failed' });
                    cleanup();
                }
                return;
            }
            if (!streamSession || frame?.type !== 'sync_frame') {
                cleanup();
                return;
            }
            try {
                const msg = (await openEnvelope({
                    key: streamSession.keys.c2sKey,
                    envelope: frame,
                    expectedType: 'sync_frame',
                    expectedSessionId: streamSession.sessionId,
                    expectedHostId: identity.id,
                    expectedDeviceId: streamSession.deviceId,
                    expectedDirection: 'c2s',
                    replayWindow: replay,
                }));
                if (closed)
                    return;
                if (msg.type === 'auth' && !upstream) {
                    upstream = openUpstreamSync({
                        ...(msg.cursor ? { cursor: msg.cursor } : {}),
                        ...(typeof msg.agentId === 'string' ? { agentId: msg.agentId } : {}),
                        ...(msg.mode === 'invalidate' ? { mode: msg.mode } : {}),
                        deviceId: streamSession.deviceId,
                        onEvent: (event) => {
                            void sendSealed(event);
                        },
                        onClose: () => cleanup(),
                    });
                }
                else if (msg.type === 'ping') {
                    await sendSealed({ type: 'pong' });
                }
            }
            catch {
                cleanup();
            }
        };
        return {
            onFrame(frame) {
                recvQueue = recvQueue.then(() => handleFrame(frame));
                return recvQueue;
            },
            close: cleanup,
        };
    }
    return {
        hostId: identity.id,
        publicIdentity: publicIdentity(identity),
        createPairInvite,
        clearPairInvites,
        listDevices,
        renameDevice(deviceId, alias) {
            return updateDevice(deviceId, { alias: cleanLabel(alias) });
        },
        revokeDevice,
        blockedList,
        unblockIp,
        handleRpcEnvelope,
        attachSyncStream,
        closeAll() {
            stopped = true;
            pairCodes.clear();
            sessions.clear();
            for (const set of activeStreamsByDevice.values()) {
                for (const close of [...set])
                    close();
            }
            activeStreamsByDevice.clear();
        },
    };
}
