export function createSyncConnection(transport, options) {
    let cursor = options.cursor;
    let socket;
    let timer;
    let stopped = false;
    let generation = 0;
    let retry = 0;
    function releaseSocket() {
        const closing = socket;
        socket = undefined;
        closing?.close();
    }
    function open() {
        timer = undefined;
        if (stopped)
            return;
        const version = ++generation;
        let retired = false;
        let failed = false;
        let pending = Promise.resolve();
        let queued = 0;
        const current = () => !stopped && version === generation;
        options.onState(retry ? 'reconnecting' : 'connecting');
        if (!current())
            return;
        const disconnect = () => {
            if (retired || version !== generation)
                return;
            retired = true;
            releaseSocket();
            // Drain frames received before close, including errors and async consumers.
            void pending.finally(() => {
                if (version !== generation)
                    return;
                if (stopped || options.reconnect === false) {
                    stopped = true;
                    options.onState('disconnected');
                    return;
                }
                timer = setTimeout(open, Math.min(500 * 2 ** retry++, 5000));
                options.onState('reconnecting');
            });
        };
        const receiver = {
            message(event) {
                if (!current() || retired || failed)
                    return;
                if (++queued > 1000) {
                    failed = true;
                    options.onError?.(new Error('Sync consumer is too slow'));
                    disconnect();
                    return;
                }
                pending = pending.then(async () => {
                    queued--;
                    if (!current() || failed)
                        return;
                    try {
                        await options.onEvent(event);
                        if (!current())
                            return;
                        if (event.type === 'ready') {
                            retry = 0;
                            options.onState('connected');
                        }
                        if (event.type === 'snapshot')
                            cursor = event.snapshot.cursor;
                        if (event.type === 'change')
                            cursor = event.change.cursor;
                        if (event.type === 'invalidate')
                            cursor = event.cursor;
                        if (event.type === 'caught_up')
                            cursor = event.cursor;
                        if (event.type === 'error') {
                            failed = true;
                            if (event.code === 'cursor_expired')
                                cursor = undefined;
                            else if (!['unavailable', 'internal_error'].includes(event.code))
                                stopped = true;
                            options.onError?.(new Error(event.code + ': ' + event.message));
                            disconnect();
                        }
                    }
                    catch (error) {
                        if (!current())
                            return;
                        failed = true;
                        options.onError?.(error instanceof Error ? error : new Error('Sync consumer failed'));
                        disconnect();
                    }
                });
            },
            close: disconnect,
            error(error) {
                if (!current() || retired)
                    return;
                options.onError?.(error);
                disconnect();
            },
        };
        let opened;
        try {
            opened = transport(cursor, receiver);
        }
        catch (error) {
            receiver.error(error instanceof Error ? error : new Error('Sync connection failed'));
            return;
        }
        if (retired || !current())
            opened.close();
        else
            socket = opened;
    }
    open();
    return {
        close() {
            if (stopped && !socket)
                return;
            stopped = true;
            generation++;
            clearTimeout(timer);
            releaseSocket();
            options.onState('disconnected');
        },
        ping: () => socket?.ping(),
        cursor: () => cursor,
    };
}
/** Browser WebSocket transport; native shells may provide the same protocol via a bridge. */
export function webSocketTransport(url, options) {
    const auth = { ...options };
    return (cursor, receiver) => {
        const socket = new WebSocket(url);
        socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', ...auth, ...(cursor ? { cursor } : {}) }));
        socket.onmessage = (message) => {
            try {
                receiver.message(JSON.parse(String(message.data)));
            }
            catch {
                receiver.error(new Error('Invalid sync message'));
            }
        };
        socket.onerror = () => receiver.error(new Error('WebSocket connection failed'));
        socket.onclose = () => receiver.close();
        return {
            close() {
                socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
                socket.close();
            },
            ping() {
                if (socket.readyState === WebSocket.OPEN)
                    socket.send(JSON.stringify({ type: 'ping' }));
            },
        };
    };
}
