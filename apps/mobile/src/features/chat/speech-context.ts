import { createContext, useContext } from 'react';
import type { SpeechClient } from '@hi-harness/client-sdk';

// Undefined selects device speech. Null means the selected Runtime is offline.
type Source = SpeechClient | null | undefined;
interface SpeechControls {
  runtime: Source;
  selectRuntime(enabled: boolean): void;
  playing: string | undefined;
  toggle(id: string, text: string): void;
  stop(): void;
}
export const Speech = createContext<SpeechControls | null>(null);
export const useSpeech = () => useContext(Speech);
