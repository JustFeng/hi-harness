import { ApplicationError, type JsonValue } from '@hi-harness/contracts';
import { isDeepStrictEqual } from 'node:util';
import type { StorageTransaction } from '@hi-harness/storage';
import type { PluginHostContext } from './api.js';

type Transaction = Pick<StorageTransaction, 'get' | 'put' | 'delete'>;
type Run = <T>(
  write: boolean,
  operation: (tx: Transaction, owner: string) => Promise<T>,
) => Promise<T>;

// Only the two bundled speech plugins need a second private record. Keep the transaction
// and the collection inside the host, never expose a database handle to plugin code.
export function speechSettingsStorage(
  pluginId: string,
  collection: string,
  digest: (input: unknown) => string,
  encode: (input: unknown) => JsonValue,
  run: Run,
) {
  if (pluginId !== 'openai-asr' && pluginId !== 'openai-tts') return {};
  async function snapshot(tx: Transaction, owner: string) {
    const originalId = digest(owner);
    const extensionId = digest(['speech-settings', owner]);
    const original = await tx.get<JsonValue>(collection, originalId);
    const extension = await tx.get<JsonValue>(collection, extensionId);
    return {
      originalId,
      extensionId,
      original,
      extension,
      revision: (original?.revision ?? 0) + (extension?.revision ?? 0) || null,
    };
  }
  return {
    speechRecords: {
      read: () =>
        run(false, async (tx, owner) => {
          try {
            return await snapshot(tx, owner);
          } catch (error) {
            // A record whose JSON cannot be decoded has no usable CAS revision.
            if (error instanceof SyntaxError && error.message.includes('JSON')) return null;
            throw error;
          }
        }),
      save(expected: number | null, primary: JsonValue, extra: JsonValue) {
        return run(true, async (tx, owner) => {
          const { originalId, extensionId, original, extension, revision } = await snapshot(
            tx,
            owner,
          );
          if (expected !== revision)
            throw new ApplicationError('conflict', 'Model settings changed');
          let onlineRevision = original?.revision ?? null;
          if (primary === null) {
            // A device-only development record has no 1.3.0 equivalent.
            if (original) await tx.delete(collection, originalId);
            onlineRevision = null;
          } else if (!isDeepStrictEqual(original?.value, primary)) {
            onlineRevision = (
              await tx.put(collection, {
                id: originalId,
                expectedRevision: onlineRevision,
                value: encode(primary),
              })
            ).revision;
          }
          const updated = await tx.put(collection, {
            id: extensionId,
            expectedRevision: extension?.revision ?? null,
            value: encode({ onlineRevision, settings: extra }),
          });
          return (onlineRevision ?? 0) + updated.revision;
        });
      },
    },
  };
}

export function speechRecords(
  storage: PluginHostContext['storage'] & ReturnType<typeof speechSettingsStorage>,
) {
  return storage.speechRecords;
}
