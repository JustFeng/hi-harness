import type { ChatMessage } from '@hi-harness/contracts';
export type Caption = { role: 'user' | 'assistant'; text: string };
export type SpokenDecision = {
  id: string;
  state: 'reading' | 'ready' | 'confirm' | 'cancel' | 'manual';
};
export const handoffWaitMs = 2300;
export type WordCheck = { heard: string; alternative: string };
export type Proposal = {
  waitingForTool?: boolean;
  wordCheck?: WordCheck;
  kind: 'task' | 'memory' | 'conclusion' | 'none';
  text: string;
  voice?: SpokenDecision;
};

export function editProposal(draft: Proposal, text: string): Proposal {
  const check = draft.wordCheck;
  return {
    kind: draft.kind,
    text,
    ...(check && text.includes(check.heard) && { wordCheck: check }),
  };
}

// Picking either word creates a fresh, manual review. No earlier spoken
// authorization can apply to the revised text.
export function chooseWord(proposal: Proposal, lines: Caption[], useAlternative: boolean) {
  const { kind, text, wordCheck } = proposal;
  if (!wordCheck || !useAlternative) return { proposal: { kind, text }, lines };
  const { heard, alternative } = wordCheck;
  const replace = (source: string) => source.replaceAll(heard, () => alternative);
  const draft = { kind, text: replace(text) };
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.role === 'user' && line.text.includes(heard))
      return { proposal: draft, lines: correctCaption(lines, i, replace(line.text)) };
  }
  return { proposal: draft, lines };
}

export function lastUserIndex(lines: readonly Caption[]) {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index]?.role === 'user') return index;
  }
  return -1;
}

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
  return [...prefix, ...discussionContext(lines, budget, 256 - prefix.length)];
}

// A spoken rejection is itself a tentative caption. Exclude the disputed
// exchange from future requests but keep the original visible for editing.
const rejection =
  /^(?:不对[,， ]*)?(?:我(?:根本)?没(?:有)?说(?:过)?(?:这句(?:话)?|这(?:个|些|些话)|那句(?:话)?)?|这句(?:话)?(?:我没说|不是我说的)|i (?:did not|didn't|didn’t|never) say that)[啊呀.。,，!！\s]*(?:(?:是)?你(?:听|识别)错了[啊呀.。,，!！\s]*)?$/iu;
export function discussionContext(lines: Caption[], size = 32000, count = 256) {
  const result: Caption[] = [];
  for (const line of recent(lines, size, count)) {
    if (line.role === 'user') {
      const previous = result.at(-1)?.role === 'assistant' ? result.length - 2 : result.length - 1;
      const question = result[previous];
      if (question?.role === 'user') {
        if (rejection.test(line.text.trim())) result.splice(previous);
        else {
          const replacement = line.text
            .trim()
            .match(
              /^不是[“「]?([^，,。？！]{1,24}?)[”」]?[，,]\s*是[“「]?([^，,。？！]{1,24}?)[”」]?[。！]?$/u,
            );
          if (replacement && question.text.includes(replacement[1]!)) {
            result.splice(previous, 2, {
              role: 'user',
              text: question.text.replaceAll(replacement[1]!, () => replacement[2]!),
            });
            continue;
          }
        }
      }
    }
    result.push(line);
  }
  return recent(result, size, count);
}

export function isCorrection(line: Caption) {
  return (
    line.role === 'user' &&
    (rejection.test(line.text.trim()) ||
      /^(?:你听错了|我说的是|不是.{1,26}[，,]\s*是|I (?:meant|said)\b)/iu.test(line.text.trim()))
  );
}
export function appendCaptions(lines: Caption[], deltas: Caption[]) {
  const result = lines.slice();
  for (const delta of deltas) {
    const last = result.at(-1);
    const previous = last?.role === delta.role ? result.pop() : undefined;
    // Some Live tags arrive split across deltas or without the closing bracket.
    const text = ((previous?.text ?? '') + delta.text).replace(
      /\[(?:breath(?:ing)?|sighs?|clear(?:s)? throat|coughs?|inhale|exhale|noise|silence)(?![a-z])\]?\s*/giu,
      '',
    );
    if (text) result.push({ role: delta.role, text });
  }
  return result;
}

// Never reuse the reply that was based on a line the caller just corrected.
export function correctCaption(lines: Caption[], index: number, text: string) {
  if (lines[index]?.role !== 'user') return lines;
  const next = lines[index + 1]?.role === 'assistant' ? index + 2 : index + 1;
  const result = lines.slice(0, index);
  if (text.trim()) result.push({ role: 'user', text: text.trim() });
  return result.concat(lines.slice(next));
}

// This only offers an editable preview. Words in the transcript cannot send it.
export function requestsHandoff(line: Caption) {
  const text = line.text.slice(-200);
  return line.role === 'assistant'
    ? /(?:请|需要|可以).{0,18}(?:点击?|按).{0,6}确认|(?:弹出|弹窗|浮窗|卡片|点一下).{0,12}确认|(?:click|tap|press).{0,24}confirm/iu.test(
        text,
      )
    : !/(?:不要|不用|先别|取消|不想|别发|don.t|do not|cancel)/iu.test(text) &&
        /(?:发|传|带|转|同步|交|回|放|提交).{0,16}主(?:会话|聊天|聊|对话|\s*session)|(?:send|share|move|take|bring).{0,35}main (?:chat|session)/iu.test(
          text,
        );
}
