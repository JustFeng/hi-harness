import { z } from 'zod';

// Use the existing delegation or summary. No separate transcription request.
export const wordInstructions =
  'Check key nouns against the whole request, including classifiers, verbs and setting. A plausible transcription can be the wrong homophone. A repeated assistant guess is not evidence. Preserve explicit spelling and the latest corrections. If a key term does not fit and a similar-sounding alternative does, keep the literal heard term in the draft and provide one wordCheck with heard and alternative. Do not invent names or change the task. Otherwise use null.';

export const wordCheckSchema = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: { heard: { type: 'string' }, alternative: { type: 'string' } },
  required: ['heard', 'alternative'],
};

const word = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{M}\p{N} ._-]+$/u);
export const wordCheck = z.strictObject({ heard: word, alternative: word }).nullish();
export type WordCheck = NonNullable<z.infer<typeof wordCheck>>;

export function checkForDraft(text: string, check: z.infer<typeof wordCheck>) {
  if (!check || check.heard === check.alternative || !text.includes(check.heard)) return;
  return check;
}
