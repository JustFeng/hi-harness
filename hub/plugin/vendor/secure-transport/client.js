import { computeIdentityId, createClientHello, finishClientHandshake, openEnvelope, openPairingAck, ReplayWindow, sealEnvelope, sealPairingRequest, } from './crypto.js';
import { createSyncConnection, } from './sync.js';
/**
 * Pair a new device with a Runtime Host over any WireChannel (Direct or Zero-Knowledge Hub).
 * The pairCode and device identity are sealed under the host's pinned X25519 public key.
 */
export async function pairDevice({ hostId, hostSignPublic, hostDhPublic, pairCode, deviceIdentity, deviceName = 'Unknown Device', deviceModel, channel, signal, }) {
    if ((await computeIdentityId(hostSignPublic)) !== hostId)
        throw new Error('host_id_mismatch');
    const { envelope, ephPrivateKey } = await sealPairingRequest({
        hostId,
        hostDhPublic,
        pairCode,
        deviceIdentity,
        deviceName,
        ...(deviceModel ? { deviceModel } : {}),
    });
    const response = await channel.exchange(envelope, signal);
    if (response.type !== 'pair_ack')
        throw new Error('invalid_pairing_ack');
    const ack = await openPairingAck({
        hostId,
        hostSignPublic,
        hostDhPublic,
        ephPrivateKey,
        ephPub: envelope.ephPub,
        envelope: response,
    });
    if (ack.deviceId !== deviceIdentity.id)
        throw new Error('device_id_mismatch');
    if (!ack.ok) {
        throw new Error(ack.error ?? 'pairing_rejected');
    }
    return {
        hostId,
        hostSignPublic,
        hostDhPublic,
        deviceId: deviceIdentity.id,
    };
}
/**
 * Create an E2EE SecureTransport implementing @hi-harness/client-sdk's ChatTransport and SyncTransport.
 * Works identically over Direct LAN channels and untrusted Hub relay channels.
 */
export async function createSecureTransport({ hostId, hostSignPublic, deviceIdentity, channel, rekeyEvery = 10000, agentId, syncMode, }) {
    let session;
    let handshaking;
    let closed = false;
    const activeStreams = new Set();
    const controller = new AbortController();
    async function handshake() {
        if (closed)
            throw new Error('transport_closed');
        return (handshaking ??= (async () => {
            const { message, state } = await createClientHello({ deviceIdentity, hostId });
            const serverHello = await channel.exchange(message, controller.signal);
            if (serverHello.type !== 'server_hello')
                throw new Error('invalid_server_hello');
            const established = await finishClientHandshake({
                hostId,
                hostSignPublic,
                deviceIdentity,
                clientState: state,
                serverHello,
            });
            if (closed)
                throw new Error('transport_closed');
            return (session = { ...established, seq: 0, replay: new ReplayWindow() });
        })().finally(() => {
            handshaking = undefined;
        }));
    }
    await handshake();
    async function rpc(input, signal = controller.signal, retry = true) {
        if (closed)
            throw new Error('transport_closed');
        // Keep in-flight responses tied to their original key and replay window across rekeys.
        const current = session && session.seq < rekeyEvery ? session : await handshake();
        const seq = ++current.seq;
        const envelope = await sealEnvelope({
            key: current.keys.c2sKey,
            type: 'rpc_req',
            sessionId: current.sessionId,
            hostId,
            deviceId: deviceIdentity.id,
            direction: 'c2s',
            seq,
            payload: input,
        });
        let response;
        try {
            response = await channel.exchange(envelope, signal);
        }
        catch (error) {
            if (retry && input.method === 'GET' && error?.status === 401) {
                if (session === current)
                    await handshake();
                return rpc(input, signal, false);
            }
            throw error;
        }
        if (response.type !== 'rpc_res')
            throw new Error('invalid_rpc_response');
        const res = (await openEnvelope({
            key: current.keys.s2cKey,
            envelope: response,
            expectedType: 'rpc_res',
            expectedSessionId: current.sessionId,
            expectedHostId: hostId,
            expectedDeviceId: deviceIdentity.id,
            expectedDirection: 's2c',
            replayWindow: current.replay,
        }));
        if (res.requestSeq !== undefined && res.requestSeq !== seq)
            throw new Error('response_mismatch');
        if (!res.ok)
            throw Object.assign(new Error(res.error ?? 'gateway_http_' + res.status), {
                status: res.status,
            });
        return res.body;
    }
    /** @hi-harness/client-sdk SyncTransport implementation over E2EE stream frames. */
    const sync = (cursor, receiver) => {
        if (closed)
            throw new Error('transport_closed');
        let streamClosed = false;
        let streamSessionId = '';
        let streamKeys;
        let streamSendSeq = 0;
        const streamReplay = new ReplayWindow(1); // Strict monotonic on ordered sync stream
        let clientState;
        function fail(err) {
            if (streamClosed)
                return;
            handle.close();
            receiver.error(err instanceof Error ? err : new Error('sync_failed'));
            receiver.close();
        }
        let sendQueue = Promise.resolve();
        const sendEncrypted = (payload) => {
            sendQueue = sendQueue
                .then(async () => {
                if (streamClosed || !streamKeys)
                    return;
                const seq = ++streamSendSeq;
                const env = await sealEnvelope({
                    key: streamKeys.c2sKey,
                    type: 'sync_frame',
                    sessionId: streamSessionId,
                    hostId,
                    deviceId: deviceIdentity.id,
                    direction: 'c2s',
                    seq,
                    payload,
                });
                if (!streamClosed)
                    rawStream.send(env);
            })
                .catch(fail);
            return sendQueue;
        };
        let recvQueue = Promise.resolve();
        const handleStreamFrame = async (frame) => {
            if (streamClosed)
                return;
            try {
                if (clientState && !streamKeys && frame?.type === 'server_hello') {
                    const established = await finishClientHandshake({
                        hostId,
                        hostSignPublic,
                        deviceIdentity,
                        clientState,
                        serverHello: frame,
                    });
                    clientState = undefined;
                    streamSessionId = established.sessionId;
                    streamKeys = established.keys;
                    await sendEncrypted({
                        type: 'auth',
                        ...(agentId ? { agentId } : {}),
                        ...(syncMode ? { mode: syncMode } : {}),
                        ...(cursor ? { cursor } : {}),
                    });
                    return;
                }
                if (!streamKeys && frame.type === 'error') {
                    receiver.message({
                        type: 'error',
                        code: frame.code === 'untrusted_device' ? 'device_revoked' : 'unauthenticated',
                        message: 'Sync authentication failed',
                        requestId: deviceIdentity.id,
                    });
                    handle.close();
                    receiver.close();
                    return;
                }
                if (!streamKeys || frame.type !== 'sync_frame')
                    throw new Error('sync_auth_failed');
                const event = await openEnvelope({
                    key: streamKeys.s2cKey,
                    envelope: frame,
                    expectedType: 'sync_frame',
                    expectedSessionId: streamSessionId,
                    expectedHostId: hostId,
                    expectedDeviceId: deviceIdentity.id,
                    expectedDirection: 's2c',
                    replayWindow: streamReplay,
                });
                if (!streamClosed)
                    receiver.message(event);
            }
            catch (err) {
                fail(err);
            }
        };
        const rawStream = channel.openStream({
            async onOpen() {
                try {
                    const hello = await createClientHello({ deviceIdentity, hostId });
                    clientState = hello.state;
                    if (!streamClosed)
                        rawStream.send(hello.message);
                }
                catch (err) {
                    fail(err);
                }
            },
            onFrame(frame) {
                recvQueue = recvQueue.then(() => handleStreamFrame(frame));
            },
            onError(err) {
                fail(err);
            },
            onClose() {
                void recvQueue.then(() => {
                    if (!streamClosed) {
                        streamClosed = true;
                        activeStreams.delete(handle);
                        receiver.close();
                    }
                });
            },
        });
        const handle = {
            ping() {
                void sendEncrypted({ type: 'ping' });
            },
            close() {
                if (streamClosed)
                    return;
                streamClosed = true;
                activeStreams.delete(handle);
                rawStream.close();
            },
        };
        activeStreams.add(handle);
        return handle;
    };
    const connections = new Set();
    const chat = {
        request: (path, method = 'GET', body) => rpc({ path, method, body, ...(agentId ? { headers: { 'X-Agent-Id': agentId } } : {}) }),
        connect(options) {
            if (closed)
                throw new Error('transport_closed');
            const connection = createSyncConnection(sync, {
                ...options,
                onState(state) {
                    if (state === 'disconnected')
                        connections.delete(connection);
                    options.onState(state);
                },
            });
            connections.add(connection);
            return connection;
        },
    };
    return {
        hostId,
        deviceId: deviceIdentity.id,
        async requestRaw(input, signal) {
            if (!signal)
                return rpc({ ...input, raw: true });
            const request = new AbortController();
            const abort = () => request.abort();
            if (signal.aborted)
                abort();
            signal.addEventListener('abort', abort);
            controller.signal.addEventListener('abort', abort);
            try {
                return (await rpc({ ...input, raw: true }, request.signal));
            }
            finally {
                signal.removeEventListener('abort', abort);
                controller.signal.removeEventListener('abort', abort);
            }
        },
        get sessionId() {
            return session?.sessionId ?? null;
        },
        get channelKind() {
            return channel.kind;
        },
        chat,
        sync,
        async rekey() {
            await handshake();
        },
        close() {
            closed = true;
            session = undefined;
            controller.abort();
            for (const connection of connections)
                connection.close();
            connections.clear();
            for (const s of [...activeStreams])
                s.close();
            activeStreams.clear();
        },
    };
}
