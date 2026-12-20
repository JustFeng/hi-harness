import { voiceInput } from './spoken-review.js';
import { AgentWork, progressSchema, workTools, workInstructions } from './agent-work.js';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { ApplicationError, type RequestContext } from '@hi-harness/contracts';
import {
  registerSpeechRoute,
  type PluginHostContext,
  type registerMediaModelSettings,
  type SpeechConnection,
  isOpenAiLiveEndpoint,
  isOpenAiLiveModel,
} from '@hi-harness/plugin-sdk';
import {
  caption,
  history,
  liveHistory,
  discuss,
  discussionModel,
  type Caption,
} from './speech-discussion.js';

const unavailable = () => new ApplicationError('unavailable', 'Live audio unavailable');
const callId = z.strictObject({ id: z.uuid() });
const audioFrame = callId.extend({
  voice: voiceInput.optional(),
  progress: progressSchema.optional(),
  sequence: z.number().int().nonnegative(),
  audio: z
    .string()
    .max(64000)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
});
export function supportsLiveSpeech(config: SpeechConnection) {
  return (
    isOpenAiLiveEndpoint(config.baseUrl) &&
    isOpenAiLiveModel(config.model) &&
    Boolean(config.headers.authorization)
  );
}

function owner({ principalId, scope }: RequestContext) {
  return JSON.stringify([scope.tenantId, scope.accountId, scope.agentId, principalId]);
}

// The provider streams continuously. Drain only new captions and audio on each desktop exchange.
export class LiveConversation {
  private socket: WebSocket;
  private audio: Buffer[] = [];
  private bytes = 0;
  private captions: z.infer<typeof caption>[] = [];
  private sequence = 0;
  private state: 'starting' | 'active' | 'closing' | 'closed' = 'starting';
  private timer: ReturnType<typeof setTimeout>;
  private work = new AgentWork();
  private send = (event: Record<string, unknown>) => this.socket.send(JSON.stringify(event));
  private resolveReady!: () => void;
  private resolveClosed!: (confirmed: boolean) => void;
  private ready = new Promise<void>((resolve) => (this.resolveReady = resolve));
  private closed = new Promise<boolean>((resolve) => (this.resolveClosed = resolve));

  constructor(config: SpeechConnection, locale: string, release: () => void, prior: Caption[]) {
    const socket = new WebSocket(config.baseUrl.replace(/^http/, 'ws') + '/live/sessions', {
      headers: config.headers,
      handshakeTimeout: 12000,
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
    });
    this.socket = socket;
    this.timer = setTimeout(() => this.close(), 15000);
    const finish = (confirmed = false) => {
      if (this.state === 'closed') return;
      this.state = 'closed';
      clearTimeout(this.timer);
      this.resolveReady();
      this.resolveClosed(confirmed);
      release();
      if (confirmed) socket.close();
      else if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
    };
    socket.on('error', () => finish());
    socket.once('close', () => finish());
    socket.once('open', () => {
      socket.send(
        JSON.stringify({
          type: 'session.start',
          session: {
            model: config.model,
            speech_eagerness: 'low',
            ...(prior.length && { input: liveHistory(prior) }),
            instructions: [
              'Talk naturally and briefly. Let the caller think out loud. Wait through hesitations, pauses between clauses, lists and unfinished thoughts. Never complete their sentence.',
              'Backchannel policy: Listen silently while the caller speaks. Do not fill a pause with acknowledgments or questions.',
              'Interruption policy: Stop immediately when the caller resumes, even mid-word. Wait for a complete thought. Respond to the latest point without resuming an obsolete answer.',
              'Ignore background voices, breathing, coughs, echo and other noise. Stay silent on unclear sounds. Do not guess a word and attribute it to the caller. Ask once about an essential missing detail, then let them rephrase or type it.',
              'Use sentence meaning to resolve sound-alike words. Check the subject against its action, environment and measure word. If still ambiguous, ask for a short description or spelling once. Never treat your own guess as confirmation.',
              'Transcripts are tentative. A denial or correction invalidates the old interpretation and any proposal based on it. Use the corrected wording. Never argue, repeat a rejected guess or treat it as a fact.',
              'Delegation policy: Delegate explicit requests for work, handoff to main chat, or progress. Discussion alone is not a request to act. Only report progress from verified status.',
              'Only after the backend returns a readback, speak that exact task and question once, then listen. Do not confirm on the caller’s behalf. Never announce a popup, ask for a click or claim submission without a corresponding result. If a handoff is unavailable, direct the caller to the Main chat control in this panel.',
              'Use the supplied prior messages to resolve references and follow-up questions. They are background only. Do not start replying to old requests.',
              'If the user asks about unavailable chat history, ask them to enable current chat context in the popup.',
              'For complex questions delegate reasoning to the backend. Respond in the language the user speaks.',
              locale.startsWith('zh') ? 'Default to Mandarin.' : 'Default to English.',
            ].join('\n'),
            audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'marin' } },
            delegation: {
              type: 'responses',
              responses: {
                model: discussionModel,
                instructions: workInstructions,
                tools: workTools,
                tool_choice: 'auto',
                parallel_tool_calls: false,
              },
            },
          },
        }),
      );
    });
    socket.on('message', (raw) => {
      try {
        const event = JSON.parse(raw.toString());
        if (event.type === 'session.closed') return finish(true);
        if (event.type === 'error') return finish();
        if (event.type === 'session.started' && this.state === 'starting') {
          this.state = 'active';
          this.touch();
          this.resolveReady();
        }
        if (this.state === 'active') this.work.receive(event, this.send);
        if (event.type === 'session.output_audio.delta' && this.state === 'active') {
          const audio = Buffer.from(event.delta, 'base64');
          this.bytes += audio.length;
          if (audio.length % 2 || this.bytes > 96000) return void this.close();
          if (audio.length) this.audio.push(audio);
        }
        if (
          event.type === 'session.input_transcript.delta' ||
          event.type === 'session.output_transcript.delta'
        ) {
          if (
            typeof event.delta !== 'string' ||
            event.delta.length > 4096 ||
            this.captions.length >= 256
          )
            return void this.close();
          if (event.delta)
            this.work.review.transcript(
              event.type === 'session.input_transcript.delta' ? 'user' : 'assistant',
              event.delta,
            );
          if (event.delta)
            this.captions.push({
              role: event.type === 'session.input_transcript.delta' ? 'user' : 'assistant',
              text: event.delta,
            });
        }
      } catch {
        finish();
      }
    });
  }
  private touch() {
    clearTimeout(this.timer);
    // Expire an abandoned desktop bridge; an active call has no wall-clock cap.
    this.timer = setTimeout(() => this.close(), 10000);
  }
  async start() {
    await this.ready;
    if (this.state !== 'active') throw unavailable();
  }
  exchange({ sequence, audio, progress, voice }: z.infer<typeof audioFrame>) {
    if (this.state !== 'active') throw unavailable();
    if (sequence !== this.sequence)
      throw new ApplicationError('conflict', 'Invalid live audio sequence');
    if (audio) {
      const bytes = Buffer.from(audio, 'base64');
      if (!bytes.length || bytes.length % 2 || bytes.toString('base64') !== audio)
        throw new ApplicationError('invalid_request', 'Expected PCM16 audio');
      if (this.socket.bufferedAmount > 96000) {
        void this.close();
        throw unavailable();
      }
      this.socket.send(JSON.stringify({ type: 'session.input_audio.append', audio }));
    }
    this.work.update(progress, this.send);
    this.sequence++;
    this.touch();
    const output = Buffer.concat(this.audio, this.bytes).toString('base64');
    this.audio = [];
    this.bytes = 0;
    const wordCheck = this.work.pendingWord;
    const proposal = this.work.takeProposal();
    const decision = this.work.review.sample(voice);
    return {
      audio: output,
      captions: this.captions.splice(0),
      busy: this.work.busy,
      ...(proposal && { proposal }),
      ...(wordCheck && { wordCheck }),
      ...(decision && { decision }),
    };
  }
  noteText(question: string, answer: string) {
    if (this.state !== 'active') return;
    // Keep written turns in the call's background context without speaking the answer again.
    const text = Array.from(
      'Text exchange already answered in chat: ' + JSON.stringify({ question, answer }),
    );
    for (let i = 0; i < text.length; i += 120) {
      this.socket.send(
        JSON.stringify({
          type: 'session.thinking.append',
          delegation_id: null,
          content: text.slice(i, i + 120).join(''),
        }),
      );
    }
  }
  async close() {
    if (this.state === 'active' || this.state === 'starting') {
      this.state = 'closing';
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.socket.terminate(), 15000);
      if (this.socket.readyState === WebSocket.OPEN)
        this.socket.send(JSON.stringify({ type: 'session.close' }));
      else this.socket.terminate();
    }
    const confirmed = await this.closed;
    return { confirmed, captions: this.captions.splice(0) };
  }
}

export function registerVoiceConversation(
  api: PluginHostContext,
  settings: ReturnType<typeof registerMediaModelSettings>,
) {
  const register: PluginHostContext['http']['register'] = (route) =>
    registerSpeechRoute(api, route);
  const calls = new Map<string, { owner: string; call: LiveConversation }>();
  const connection = async () => {
    const config = await settings.connection();
    if (api.signal.aborted || !supportsLiveSpeech(config)) throw unavailable();
    return config;
  };
  api.signal.addEventListener(
    'abort',
    () => {
      for (const { call } of calls.values()) void call.close();
    },
    { once: true },
  );
  register({
    method: 'GET',
    path: '/capabilities',
    async handle() {
      if (!(await settings.available()))
        return { body: { live: (await settings.configured()) ? 'disabled' : 'setup' } };
      const config = await connection();
      return { body: { live: 'ready', liveModel: config.model } };
    },
  });
  function lookup(id: string, context: RequestContext) {
    const entry = calls.get(id);
    if (!entry || entry.owner !== owner(context))
      throw new ApplicationError('not_found', 'Voice conversation expired');
    return entry.call;
  }
  register({
    method: 'POST',
    path: '/live/start',
    async handle({ body, context, signal }) {
      const { id, locale, prior } = callId
        .extend({ locale: z.string().max(35), prior: history.default([]) })
        .parse(body);
      const config = await connection();
      const key = owner(context);
      if (signal.aborted || calls.size >= 8) throw unavailable();
      if (calls.has(id) || [...calls.values()].some((entry) => entry.owner === key))
        throw new ApplicationError('conflict', 'Voice conversation already active');
      const call = new LiveConversation(config, locale, () => calls.delete(id), prior);
      calls.set(id, { owner: key, call });
      const cancel = () => void call.close();
      signal.addEventListener('abort', cancel, { once: true });
      try {
        await call.start();
        return { body: { id } };
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
  });
  register({
    method: 'POST',
    path: '/live/exchange',
    async handle({ body, context }) {
      const frame = audioFrame.parse(body);
      return { body: lookup(frame.id, context).exchange(frame) };
    },
  });
  register({
    method: 'POST',
    path: '/live/end',
    async handle({ body, context }) {
      const { id } = callId.parse(body);
      return { body: await lookup(id, context).close() };
    },
  });
  for (const path of ['/live/summary', '/live/text'])
    register({
      method: 'POST',
      path,
      async handle({ body, context, signal }) {
        const { transcript, id, progress, handoff } = z
          .strictObject({
            transcript: history,
            id: z.uuid().optional(),
            progress: progressSchema.optional(),
            handoff: z.boolean().optional(),
          })
          .parse(body);
        if (id && path !== '/live/text')
          throw new ApplicationError('invalid_request', 'Unexpected call');
        const active = id ? lookup(id, context) : undefined;
        if (
          !transcript.some((c) => c.role === 'user' && c.text.trim()) ||
          (path === '/live/text' && transcript.at(-1)?.role !== 'user')
        )
          throw new ApplicationError('invalid_request', 'Invalid transcript');
        const result = await discuss(
          await connection(),
          transcript,
          AbortSignal.any([api.signal, signal, AbortSignal.timeout(30000)]),
          path === '/live/summary',
          progress,
          handoff && path === '/live/summary',
        );
        if (active) active.noteText(transcript.at(-1)!.text, result.text);
        return { body: result };
      },
    });
}
