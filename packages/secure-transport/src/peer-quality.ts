// Probe the ordered data channel, not RPC execution time. A busy Runtime or a
// slow model should not cause a route change. Only race the Hub on a slow echo.
const slowMs = 700;
const compareMs = 1000;

export function monitorPeer(
  sendPeer: (id: number) => void,
  sendRelay: (id: number) => void,
  switchToRelay: () => void,
) {
  let closed = false;
  let id = 0;
  let strikes = 0;
  let lastActivity = performance.now();
  let idle = false;
  let sentAt = 0;
  let relayAt: number | undefined;
  let peerMs = Infinity;
  let relayMs = Infinity;
  let timer = setTimeout(probe, 600);

  function probe() {
    idle = false;
    sentAt = performance.now();
    peerMs = relayMs = Infinity;
    relayAt = undefined;
    const sample = ++id;
    timer = setTimeout(() => {
      if (peerMs < slowMs) {
        strikes = 0;
        idle = performance.now() - lastActivity > 10_000;
        timer = setTimeout(probe, idle ? 10_000 : compareMs);
        return;
      }
      relayAt = performance.now();
      timer = setTimeout(compare, compareMs);
      sendRelay(sample);
    }, slowMs);
    sendPeer(sample);
  }

  function compare() {
    const elapsed = performance.now() - sentAt;
    // Ignore suspended timers and a missing or equally slow relay. Require two
    // consecutive comparisons, then stay on the relay for this session.
    const better =
      elapsed < slowMs + compareMs + 500 &&
      Math.min(peerMs, elapsed) >= Math.max(slowMs, 2 * relayMs + 200);
    strikes = better ? strikes + 1 : 0;
    if (strikes >= 2) return switchToRelay();
    probe();
  }

  return {
    activity() {
      if (closed) return;
      lastActivity = performance.now();
      if (!idle) return;
      idle = false;
      clearTimeout(timer);
      timer = setTimeout(probe, 600);
    },
    peerEcho(sample: number) {
      if (!closed && sample === id && peerMs === Infinity) peerMs = performance.now() - sentAt;
    },
    relayEcho(sample: number) {
      if (!closed && sample === id && relayAt !== undefined && relayMs === Infinity)
        relayMs = performance.now() - relayAt;
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
