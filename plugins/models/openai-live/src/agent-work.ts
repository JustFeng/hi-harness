import {
  checkForDraft,
  wordCheck,
  wordCheckSchema,
  wordInstructions,
  type WordCheck,
} from './word-check.js';
import { SpokenReview, category } from './spoken-review.js';
import { z } from 'zod';

// Only execution metadata crosses into the voice session. The desktop keeps the
// conversation, message and run identifiers and performs the explicit handoff.
export const progressSchema = z.strictObject({
  status: z.enum([
    'submitted',
    'queued',
    'starting',
    'running',
    'awaiting_approval',
    'awaiting_input',
    'succeeded',
    'failed',
    'cancelled',
    'unknown_outcome',
  ]),
  toolCalls: z.number().int().nonnegative(),
});
export type Progress = z.infer<typeof progressSchema>;
export const workInstructions = [
  wordInstructions,
  'If the result requests word review, ask the caller to pick the intended spelling in the preview. Never read both homophones aloud or ask for execution before the choice.',
  'Use prepare_hh_task for an explicit request to do work or bring agreed points back to the main chat. Always call the tool before discussing confirmation. Do not invent a popup. Ignore noise, false starts and rejected interpretations. Do not prepare tasks for small talk, cancelled requests or hypothetical ideas.',
  'Preserve the user’s limits and language. For a discussion handoff, provide a concise summary for the main chat, respecting any request not to act. Do not interpret speech as confirmation. If the tool returns a readback, return only that exact text and question for the voice assistant to speak. Only awaiting_user_confirmation means there is a proposal. Never claim that work has started based on a proposal.',
  'Use get_hh_progress for status questions. Only report the returned status. A submitted task may still be queued. Never invent results or percentages. The user can view results and approvals in the main chat. You may keep talking while work runs.',
].join(' ');
export const workTools = [
  {
    type: 'function',
    name: 'prepare_hh_task',
    description: 'Show an editable task for the user to review. This never runs it.',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        wordCheck: wordCheckSchema,
        category: {
          type: 'string',
          enum: category.options,
          description:
            'inspect for inspection or analysis, local_edit for ordinary local code edits, create_task for a local task. Always use manual for deletion, publication, external communications, credentials, payments, destructive or uncertain actions.',
        },
        text: {
          type: 'string',
          description:
            'Concise task in the user’s language. Include scope, corrections and constraints. Do not quote the transcript.',
        },
      },
      required: ['text', 'category', 'wordCheck'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'get_hh_progress',
    description: 'Read the latest confirmed task status from this conversation.',
    strict: true,
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
];
const fn = z.object({
  type: z.literal('function_call'),
  call_id: z.string().min(1).max(256),
  name: z.string(),
  arguments: z.string().max(24000),
});
const draft = z.strictObject({
  wordCheck,
  category: category.default('manual'),
  text: z.string().trim().min(1).max(4000),
});
const terminal = new Set([
  'response.failed',
  'response.incomplete',
  'response.cancelled',
  'response.error',
  'error',
]);
type Step = { responseId?: string; calls: Map<string, z.infer<typeof fn>>; rounds: number };
type Send = (event: Record<string, unknown>) => void;

export function workContext(progress?: Progress) {
  return (
    'HH task status: ' +
    JSON.stringify(progress ?? { status: 'no_confirmed_task' }) +
    '. Use this only to answer progress questions. Do not infer any task result.'
  );
}

export class AgentWork {
  readonly review = new SpokenReview();
  private steps = new Map<string, Step>();
  private proposal: string | undefined;
  pendingWord: WordCheck | undefined;
  private status: Progress | undefined;
  private completed = new Set<string>();

  get busy() {
    return this.steps.size > 0;
  }
  takeProposal() {
    const text = this.proposal;
    this.proposal = undefined;
    this.pendingWord = undefined;
    return text;
  }
  update(progress: Progress | undefined, send: Send) {
    if (
      !progress ||
      (progress.status === this.status?.status && progress.toolCalls === this.status.toolCalls)
    )
      return;
    this.status = progress;
    send({ type: 'session.thinking.append', delegation_id: null, content: workContext(progress) });
  }

  // Live forwards Responses lifecycle events. Submit the entire completed
  // batch once, then resume that backend. No function has execution authority.
  receive(
    event: {
      type: string;
      delegation?: { id?: unknown };
      delegation_id?: unknown;
      event?: {
        type?: string;
        response?: { id?: string };
        response_id?: string;
        item?: { type?: string };
      };
    },
    send: Send,
  ) {
    if (event.type === 'session.delegation.created' && typeof event.delegation?.id === 'string') {
      const id = event.delegation.id;
      if (!this.steps.has(id)) this.steps.set(id, { calls: new Map(), rounds: 0 });
      return;
    }
    const inner = event.event;
    if (event.type !== 'response.event' || !inner?.type) return;
    const responseId = inner.response?.id ?? inner.response_id;
    if (responseId && this.completed.has(responseId)) return;
    const id =
      typeof event.delegation_id === 'string'
        ? event.delegation_id
        : responseId && [...this.steps].find(([, s]) => s.responseId === responseId)?.[0];
    if (!id) return;
    const step = this.steps.get(id);
    if (!step) return;
    if (responseId) step.responseId = responseId;
    if (terminal.has(inner.type)) {
      this.steps.delete(id);
      return;
    }
    if (inner.type === 'response.output_item.done' && inner.item?.type === 'function_call') {
      const call = fn.parse(inner.item);
      if (step.calls.size >= 8) throw new Error('voice_tool_limit');
      step.calls.set(call.call_id, call);
    }
    if (inner.type !== 'response.completed') return;
    if (responseId) {
      this.completed.add(responseId);
      if (this.completed.size > 128) this.completed.delete(this.completed.values().next().value!);
    }
    if (!step.calls.size) {
      this.steps.delete(id);
      return;
    }
    if (++step.rounds > 4) throw new Error('voice_continuation_limit');
    for (const call of step.calls.values()) {
      const output = this.invoke(call);
      send({
        type: 'response.item.create',
        item: {
          type: 'function_call_output',
          call_id: call.call_id,
          output: JSON.stringify(output),
        },
      });
    }
    step.calls.clear();
    send({ type: 'response.create' });
  }

  private invoke(call: z.infer<typeof fn>) {
    let args: unknown;
    try {
      args = JSON.parse(call.arguments);
    } catch {
      return { error: 'invalid_arguments' };
    }
    if (call.name === 'get_hh_progress') return this.status ?? { status: 'no_confirmed_task' };
    if (call.name !== 'prepare_hh_task') return { error: 'unsupported_tool' };
    const input = draft.safeParse(args);
    if (!input.success) return { error: 'invalid_arguments' };
    if (
      this.status &&
      [
        'submitted',
        'queued',
        'starting',
        'running',
        'awaiting_approval',
        'awaiting_input',
        'unknown_outcome',
      ].includes(this.status.status)
    )
      return { status: 'already_submitted', progress: this.status };
    if (this.proposal) return { status: 'pending_review', started: false };
    this.proposal = input.data.text;
    this.pendingWord = checkForDraft(input.data.text, input.data.wordCheck);
    const spoken = this.review.offer(
      input.data.text,
      input.data.wordCheck ? 'manual' : input.data.category,
    );
    if (this.pendingWord) return { status: 'awaiting_word_review', started: false };
    return { status: 'awaiting_user_confirmation', started: false, ...spoken };
  }
}
