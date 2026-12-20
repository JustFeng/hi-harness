import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, Keyboard, Linking, Platform, type TextInput } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useLocale } from '../../i18n/locale';

type Selection = { start: number; end: number };
type Failure =
  | 'unsupported'
  | 'unavailable'
  | 'noInput'
  | 'noSpeech'
  | 'interrupted'
  | 'timeout'
  | 'speechDenied'
  | 'micDenied';
export type DictationPhase = 'preparing' | 'ready' | 'listening' | 'finishing' | 'review';
interface DictationEvent {
  id: string;
  kind: 'ready' | 'started' | 'partial' | 'segment' | 'final' | 'error';
  text: string;
  reason?: Failure;
  online?: boolean;
}

interface DictationModule {
  allowsOnlineRecognition(): boolean;
  setOnlineRecognition(enabled: boolean): void;
  prepare(id: string, locale: string): Promise<void>;
  start(id: string): Promise<void>;
  finish(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  addListener(name: 'onDictation', callback: (event: DictationEvent) => void): { remove(): void };
}

interface Session {
  id: string;
  selection: Selection;
  phase: DictationPhase;
  online: boolean;
  committed: string;
  partial: string;
  subscription?: { remove(): void };
}

const speech =
  Platform.OS === 'ios' ? requireOptionalNativeModule<DictationModule>('HhDictation') : null;
export const dictationPreference = speech
  ? {
      get: () => speech.allowsOnlineRecognition(),
      set: (value: boolean) => speech.setOnlineRecognition(value),
    }
  : null;
let serial = 0;

function join(left: string, right: string) {
  return left + (/[a-zA-Z0-9,.!?]$/.test(left) && /^[a-zA-Z0-9]/.test(right) ? ' ' : '') + right;
}

function preview(original: string, session: Session) {
  const { start, end } = session.selection;
  const transcript = join(session.committed, session.partial);
  if (!transcript) return { text: original, selection: session.selection };
  const prefix = join(original.slice(0, start), transcript);
  return {
    text: join(prefix, original.slice(end)),
    selection: { start: prefix.length, end: prefix.length },
  };
}

function release(session: Session) {
  if (!session.subscription) return;
  session.subscription.remove();
  delete session.subscription;
  // Both the listener and the native commands are scoped by ID. Old callbacks
  // and delayed teardown cannot mutate or stop a subsequent dictation.
  // The view may already be gone when the bridge is being torn down.
  void speech?.cancel(session.id).catch(() => console.warn('Unable to cancel dictation'));
}

export function useDictation(value: string, commit: (value: string) => void, scope?: string) {
  const { t, language } = useLocale();
  const input = useRef<TextInput>(null);
  const focusWhenReady = useRef(false);
  const selection = useRef<Selection | null>(null);
  const current = useRef<Session | null>(null);
  const [state, setState] = useState<{
    phase: DictationPhase;
    text: string;
    online: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    // Never persist partial results. Navigation and external edits invalidate
    // the captured range, even if recognition is still waiting for permission.
    setState(null);
    return () => {
      const previous = current.current;
      current.current = null;
      if (previous) release(previous);
    };
  }, [scope, value, language]);

  useLayoutEffect(() => {
    if (!state && focusWhenReady.current) {
      focusWhenReady.current = false;
      input.current?.focus();
    }
    if (!state && selection.current) {
      const { start, end } = selection.current;
      if (start >= 0 && end <= value.length) input.current?.setSelection(start, end);
    }
  }, [state]);

  const close = (keep: boolean) => {
    const session = current.current;
    if (!session) return;
    current.current = null;
    release(session);
    const result = preview(value, session);
    selection.current = keep ? result.selection : session.selection;
    setState(null);
    if (keep && result.text !== value) commit(result.text);
  };

  const prepare = () => {
    if (!speech || !scope || current.current) return;
    const cursor = selection.current;
    Keyboard.dismiss();
    const session: Session = {
      id: String(++serial),
      selection:
        cursor && cursor.start >= 0 && cursor.end <= value.length
          ? cursor
          : { start: value.length, end: value.length },
      phase: 'preparing',
      online: false,
      committed: '',
      partial: '',
    };
    current.current = session;
    const update = (phase: DictationPhase) => {
      session.phase = phase;
      setState({ phase, online: session.online, text: preview(value, session).text });
    };
    const fail = (reason: Failure) => {
      if (current.current !== session) return;
      if (session.partial || session.committed) {
        release(session);
        update('review');
        return;
      }
      close(false);
      const message = t(`chat.dictation.${reason}`);
      if (reason === 'micDenied' || reason === 'speechDenied') {
        Alert.alert(t('chat.dictate'), message, [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.openSettings'), onPress: () => void Linking.openSettings() },
        ]);
      } else Alert.alert(t('chat.dictate'), message);
    };
    update('preparing');
    session.subscription = speech.addListener('onDictation', (event) => {
      if (current.current !== session || event.id !== session.id || session.phase === 'review')
        return;
      if (event.kind === 'ready') {
        if (session.phase !== 'preparing') return;
        session.online = !!event.online;
        return update('ready');
      }
      if (event.text) session.partial = event.text;
      if (event.kind === 'error') return fail(event.reason || 'unavailable');
      if (event.kind === 'final') {
        if (!session.partial && !session.committed) return fail('noSpeech');
        close(true);
        return;
      }
      if (event.kind === 'segment') {
        session.committed = join(session.committed, session.partial);
        session.partial = '';
      }
      update(session.phase === 'finishing' ? 'finishing' : 'listening');
    });
    void speech
      .prepare(session.id, language === 'zh-CN' ? 'zh-CN' : 'en-US')
      .catch(() => fail('unavailable'));
  };

  const start = () => {
    const session = current.current;
    if (!session || !speech || session.phase !== 'ready') return;
    session.phase = 'listening';
    setState({ phase: 'listening', online: session.online, text: value });
    void speech.start(session.id).catch(() => {
      if (current.current !== session) return;
      close(false);
      Alert.alert(t('chat.dictate'), t('chat.dictation.noInput'));
    });
  };

  const finish = () => {
    const session = current.current;
    if (!session || !speech) return;
    if (session.phase === 'review') return close(true);
    if (session.phase !== 'listening') return;
    session.phase = 'finishing';
    setState({ phase: 'finishing', online: session.online, text: preview(value, session).text });
    void speech.finish(session.id).catch(() => {
      if (current.current !== session) return;
      release(session);
      session.phase = 'review';
      setState({ phase: 'review', online: session.online, text: preview(value, session).text });
    });
  };

  return {
    visible: Boolean(speech && scope),
    phase: state?.phase,
    online: state?.online ?? false,
    value: state?.text ?? value,
    input,
    onSelectionChange: (range: Selection) => {
      if (!current.current) selection.current = range;
    },
    prepare,
    start,
    finish,
    keyboard: () => {
      focusWhenReady.current = true;
      close(false);
    },
    cancel: () => close(false),
  };
}
