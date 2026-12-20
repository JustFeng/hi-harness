import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatSnapshot } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { isWorking, projectVoiceWork, type VoiceWork } from '@hi-harness/client-sdk/live-voice';

export function useSpeechWork(
  snapshot: ChatSnapshot | undefined,
  hidden: boolean,
  parked: boolean,
) {
  const [task, setTask] = useState<VoiceWork>();
  const current = useRef<VoiceWork | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = task;
  }, [task]);
  const watched = !!task && snapshot?.conversationId === task.conversationId && !hidden;
  const pending = isWorking(task?.progress);

  useEffect(() => {
    if (!pending || !watched || !snapshot) return;
    setTask((previous) => previous && projectVoiceWork(previous, snapshot));
  }, [snapshot, watched, pending, task?.messageId]);

  // The native window owns one sync socket. Only while the main chat is not
  // subscribed, fetch a bounded page for the single outstanding receipt.
  useEffect(() => {
    if (!task || !pending || watched || parked) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const next = await client.get(task.conversationId, 16);
        if (!disposed)
          setTask((previous) =>
            previous && previous.messageId === task.messageId
              ? projectVoiceWork(previous, next)
              : previous,
          );
      } catch {
        if (!disposed)
          setTask((previous) =>
            previous && previous.messageId === task.messageId
              ? { ...previous, progress: { ...previous.progress, status: 'unknown_outcome' } }
              : previous,
          );
      }
      if (!disposed) timer = setTimeout(() => void read(), 3000);
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [task?.conversationId, task?.messageId, watched, pending, parked]);

  return {
    task,
    pending,
    latest: current,
    submitted(conversationId: string, messageId: string, text: string) {
      const next: VoiceWork = {
        conversationId,
        messageId,
        text,
        progress: { status: 'submitted', toolCalls: 0 },
      };
      current.current = next;
      setTask(next);
    },
  };
}
