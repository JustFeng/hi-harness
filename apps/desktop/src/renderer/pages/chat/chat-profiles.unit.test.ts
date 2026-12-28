import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatProfile } from '@hi-harness/contracts';
import { readChatProfiles, resolveChatProfiles } from './chat-profiles.js';

function fixture(unavailable: string[] = []) {
  const calls: unknown[] = [];
  const profiles: ChatProfile[] = ['pi', 'codex', 'opencode'].map((kind) => ({
    kind,
    profileId: kind,
    hostId: 'local',
    availability: kind === 'codex' ? 'unavailable' : 'ready',
  }));
  const load = (id?: string) =>
    readChatProfiles(
      {
        async profiles(...args) {
          calls.push(args);
          if (args[1] === 'selection') return profiles;
          assert.ok(args[2]);
          return profiles
            .filter((p) => p.profileId === args[2])
            .map(
              (p): ChatProfile => ({
                ...p,
                availability: unavailable.includes(p.profileId) ? 'unavailable' : 'ready',
              }),
            );
        },
      },
      id,
    );
  return { load, calls };
}
test('a first-open Goal probes the inherited snapshot profile without writing a selection', async () => {
  const { load, calls } = fixture();
  const { target } = await resolveChatProfiles(
    load,
    await load(),
    undefined,
    'codex',
    false,
    false,
  );
  assert.equal(target?.availability, 'ready');
  assert.deepEqual(calls, [
    [undefined, 'selection'],
    [undefined, true, 'codex'],
  ]);
});
test('cold Main probes only preferred Codex or the first available candidate', async () => {
  for (const preferCodex of [true, false]) {
    const { load, calls } = fixture();
    const { target } = await resolveChatProfiles(
      load,
      await load(),
      undefined,
      undefined,
      true,
      preferCodex,
    );
    const id = preferCodex ? 'codex' : 'pi';
    assert.equal(target?.profileId, id);
    assert.deepEqual(calls, [
      [undefined, 'selection'],
      [undefined, true, id],
    ]);
  }
});
test('unbound Main probes cold Codex when the directory advertises an uninstalled runtime', async () => {
  const { load, calls } = fixture(['pi']);
  const result = await resolveChatProfiles(load, await load(), undefined, undefined, true, false);
  assert.equal(result.selectedId, 'codex');
  assert.equal(result.target?.availability, 'ready');
  assert.deepEqual(result.items, [result.target]);
  assert.deepEqual(calls, [
    [undefined, 'selection'],
    [undefined, true, 'pi'],
    [undefined, true, 'codex'],
  ]);
});
test('Main retains the failed candidate when the fallback is also unavailable', async () => {
  const { load, calls } = fixture(['pi', 'codex']);
  const result = await resolveChatProfiles(load, await load(), undefined, undefined, true, false);
  assert.equal(result.selectedId, 'pi');
  assert.equal(result.target?.availability, 'unavailable');
  assert.equal(calls.length, 3);
});
test('Main never replaces an unavailable saved selection with a different runtime', async () => {
  const { load, calls } = fixture(['pi']);
  const result = await resolveChatProfiles(load, await load('pi'), 'pi', 'pi', true, true);
  assert.equal(result.selectedId, 'pi');
  assert.equal(result.target?.availability, 'unavailable');
  assert.deepEqual(calls, [[undefined, true, 'pi']]);
});
test('a saved profile needs one targeted probe unless the snapshot changed', async () => {
  const { load, calls } = fixture();
  const initial = await load('pi');
  await resolveChatProfiles(load, initial, 'pi', 'pi', false, false);
  assert.equal(calls.length, 1);
  const { target } = await resolveChatProfiles(load, initial, 'pi', 'codex', false, false);
  assert.equal(target?.profileId, 'codex');
  assert.deepEqual(calls, [
    [undefined, true, 'pi'],
    [undefined, true, 'codex'],
  ]);
});
