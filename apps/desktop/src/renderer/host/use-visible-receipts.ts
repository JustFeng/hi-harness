import { useCallback, useEffect, useRef } from 'react';
import { client, deviceClient } from './chat-client.js';

// A mounted background tab, a preloaded card and a system banner are not reads.
export function useVisibleReceipts(
  kind: 'speak' | 'progress' | 'todo',
  active: boolean,
  conversationId?: string,
  onVisible?: (ids: string[]) => void,
) {
  const targets = useRef(new Map<HTMLElement, string>());
  const observer = useRef<IntersectionObserver | undefined>(undefined);
  const completed = useRef(new Set<string>());
  const onRead = useRef(onVisible);
  useEffect(() => {
    onRead.current = onVisible;
  }, [onVisible]);
  useEffect(() => {
    completed.current.clear();
  }, [conversationId]);
  const attach = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const id = node.dataset.chatMessage ?? node.dataset.updateId ?? node.dataset.taskId;
    if (!id) return;
    targets.current.set(node, id);
    observer.current?.observe(node);
    return () => {
      observer.current?.unobserve(node);
      targets.current.delete(node);
      completed.current.delete(id);
    };
  }, []);
  useEffect(() => {
    if (!active || !window.IntersectionObserver || (kind === 'speak' && !conversationId)) return;
    const visible = new Set<HTMLElement>();
    let timer: number | undefined;
    let disposed = false;
    const send = async () => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      const ids = new Set<string>();
      for (const node of visible) {
        const id = targets.current.get(node);
        if (!id || !node.isConnected) {
          visible.delete(node);
          continue;
        }
        if (!completed.current.has(id)) ids.add(id);
      }
      if (!ids.size) return;
      const batch = [...ids].slice(0, 100);
      onRead.current?.(batch);
      for (const id of batch) completed.current.add(id);
      try {
        if (kind === 'speak') await client.markNotificationsRead(conversationId!, batch);
        else await deviceClient.markItemsRead(kind, batch);
        if (!disposed && ids.size > 100) schedule();
      } catch {
        // A subsequent focus or intersection can retry a lost receipt.
        for (const id of batch) completed.current.delete(id);
      }
    };
    function schedule() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void send(), 150);
    }
    const current = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const node = e.target as HTMLElement;
        if (e.isIntersecting && e.intersectionRect.height > 0) visible.add(node);
        else visible.delete(node);
      }
      schedule();
    });
    observer.current = current;
    for (const node of targets.current.keys()) current.observe(node);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
      current.disconnect();
      observer.current = undefined;
    };
  }, [active, conversationId, kind]);
  return attach;
}
