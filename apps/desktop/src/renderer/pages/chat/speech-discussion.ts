import type { ChatMessage } from '@hi-harness/contracts';
export type Caption = { role: 'user' | 'assistant'; text: string };
export type SpokenDecision = {
  id: string;
  state: 'reading' | 'ready' | 'confirm' | 'cancel' | 'manual';
};
export type Proposal = {
  kind: 'task' | 'memory' | 'conclusion' | 'none';
  text: string;
  voice?: SpokenDecision;
};

// Retain the full local transcript, but bound the text sent with each new request.
export function recent(lines: readonly Caption[], size = 32000, count = 256) {
  const result: Caption[] = [];
  for (let i = lines.length - 1; i >= 0 && size > 0 && result.length < count; i--) {
    const line = lines[i]!;
    if (!line.text.trim()) continue;
    const text = line.text.slice(-size);
    result.push({ role: line.role, text });
    size -= text.length;
  }
  return result.reverse();
}
export function visibleContext(messages: readonly ChatMessage[]) {
  const visible = messages
    .slice(-24)
    .filter(
      (m) =>
        !m.extension &&
        !m.card &&
        !m.userInputRequest &&
        m.source?.kind !== 'event' &&
        m.source?.kind !== 'session' &&
        m.origin !== 'event' &&
        m.origin !== 'session',
    );
  return recent(visible, 4000, 12);
}
export function withHistory(history: Caption[], lines: Caption[]) {
  const prefix = recent(history, 4000, 12);
  const budget = 32000 - prefix.reduce((n, m) => n + m.text.length, 0);
  return [...prefix, ...recent(lines, budget, 256 - prefix.length)];
}
export function appendCaptions(lines: Caption[], deltas: Caption[]) {
  const result = lines.slice();
  for (const delta of deltas) {
    const last = result.at(-1);
    if (last?.role === delta.role)
      result[result.length - 1] = { ...last, text: last.text + delta.text };
    else result.push(delta);
  }
  return result;
}
