import type { ChatProfile } from '@hi-harness/contracts';
import type { client } from '../../host/chat-client.js';

export function readChatProfiles(api: Pick<typeof client, 'profiles'>, profileId?: string) {
  return profileId
    ? api.profiles(undefined, true, profileId)
    : api.profiles(undefined, 'selection');
}

// Selection is a directory, not a readiness check. In particular it marks cold Codex profiles unavailable.
export async function resolveChatProfiles(
  load: (id?: string) => Promise<ChatProfile[]>,
  initial: ChatProfile[],
  requestedId: string | undefined,
  snapshotId: string | undefined,
  desktopMain: boolean,
  preferCodex: boolean,
) {
  let selectedId = snapshotId ?? requestedId;
  const coldMain = desktopMain && !selectedId;
  const codex = coldMain
    ? initial.find((p) => p.profileId === 'codex' && p.kind === 'codex')
    : undefined;
  if (coldMain) {
    const preferred = preferCodex && codex;
    const candidate = preferred || initial.find((p) => p.availability === 'ready') || initial[0];
    selectedId = candidate?.profileId;
  }
  const items = selectedId && selectedId !== requestedId ? await load(selectedId) : initial;
  const target = selectedId
    ? items.find((p) => p.profileId === selectedId)
    : items.find((p) => p.availability === 'ready');
  // The directory can advertise an uninstalled runtime as ready while hiding cold Codex.
  // Only probe the default alternative for an unbound Main, never a saved or recovering selection.
  if (
    codex &&
    codex.profileId !== selectedId &&
    !codex.desktopDefaultConnection &&
    target?.availability !== 'ready' &&
    !target?.recovering
  ) {
    const fallback = await load(codex.profileId);
    const ready = fallback.find(
      (p) => p.profileId === codex.profileId && p.availability === 'ready',
    );
    if (ready) return { items: fallback, target: ready, selectedId: ready.profileId };
  }
  return { items, target, selectedId };
}
