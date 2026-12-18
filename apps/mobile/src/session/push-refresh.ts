// Each active session owns one refresh timer. Background execution is not required.
export const pushRefreshIntervalMs = 15 * 60 * 1000;
export function startPushRefresh(isForeground: () => boolean, refresh: () => void) {
  const timer = setInterval(() => {
    if (isForeground()) refresh();
  }, pushRefreshIntervalMs);
  return () => clearInterval(timer);
}
