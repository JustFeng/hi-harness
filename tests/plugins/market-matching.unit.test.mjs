import assert from 'node:assert/strict';
import test from 'node:test';
import { marketCardRef } from '@hi-harness/contracts';
import { searchCards } from '../../apps/desktop/dist/renderer/app/market/search.js';
import {
  matchIdea,
  matchTheme,
  matchPet,
  matchPlugin,
  sameTarget,
} from '../../apps/desktop/dist/renderer/app/market/match.js';

test('market targets retain activation and selection identity and protect built-in resources', () => {
  const item = { data: { pluginId: 'ideas', ideaId: 'weekly', mode: 'registered' } };
  const registered = { id: 'weekly', pluginId: 'ideas', activationId: 'one' };
  assert.equal(matchIdea(item, [{ ...registered, pluginId: 'other' }]).match.relation, 'absent');
  assert.equal(
    sameTarget(
      matchIdea(item, [registered]),
      matchIdea(item, [{ ...registered, activationId: 'two' }]),
    ),
    false,
  );
  const pet = { version: 'beta', data: { contentDigest: 'next' } };
  const existing = { id: 'cat', version: 'beta', contentDigest: 'previous', status: 'available' };
  const state = { currentPetId: 'cat', currentContentDigest: 'previous', selectionRevision: 'one' };
  assert.equal(matchPet(pet, existing, state).match.relation, 'conflict');
  const imported = { ...existing, source: 'imported' };
  const target = matchPet(pet, imported, state);
  assert.deepEqual(target.match, { origin: 'imported', relation: 'different', active: true });
  assert.equal(
    sameTarget(target, matchPet(pet, imported, { ...state, selectionRevision: 'two' })),
    false,
  );
  const theme = { manifest: existing, contentDigest: 'previous', builtin: false };
  assert.equal(matchTheme(pet, theme, 'cat').match.relation, 'conflict');
  assert.equal(matchTheme(pet, { ...theme, contentDigest: 'next' }, 'cat').match.relation, 'same');
});
test('only the exact registration, package, version, and receipt can claim a market installation', () => {
  const item = {
    id: 'plugin/plugins/tool',
    version: '1.0.0',
    data: {
      name: '@example/tool',
      pluginId: 'tool',
      pluginKind: 'extension',
      integrity: 'verified',
    },
  };
  const manifest = { id: 'tool', version: item.version, kind: 'extension' };
  const catalog = [{ manifest, packageName: item.data.name, removable: true }];
  const view = { ...catalog[0], installationId: 'first', state: 'enabled' };
  const receipt = {
    id: item.id,
    version: item.version,
    integrity: item.data.integrity,
    registryId: 'demo',
  };
  const match = (changes) => matchPlugin(item, 'demo', catalog, [{ ...view, ...changes }]);
  assert.equal(match({}).match.verifiedInstall, undefined);
  assert.equal(match({ marketReceipt: receipt }).match.verifiedInstall, true);
  for (const field of Object.keys(receipt))
    assert.equal(
      match({ marketReceipt: { ...receipt, [field]: 'other' } }).match.verifiedInstall,
      undefined,
    );
  assert.equal(match({ state: 'registered' }).match.active, false);
  assert.equal(match({ packageName: 'another' }).match.relation, 'conflict');
  assert.equal(match({ developmentTrial: {} }).match.origin, 'trial');
  assert.equal(matchPlugin(item, 'demo', [{ manifest }], []).match.origin, 'builtin');
  assert.equal(sameTarget(match({}), match({ installationId: 'second' })), false);
});

test('discovery searches localized titles, summaries and tags in publisher order', () => {
  const first = {
    id: 'idea/ideas/reading',
    version: '1.0.0',
    tags: ['learning'],
    copy: {
      en: { title: 'Reading notes', summary: 'Three ideas' },
      'zh-CN': { title: '读书笔记', summary: '三个要点' },
    },
  };
  const second = {
    ...first,
    id: 'idea/ideas/weekly',
    copy: { ...first.copy, en: { title: 'Weekly report', summary: 'Review your notes' } },
  };
  const items = [first, second];
  assert.deepEqual(searchCards(items, '  ', 'en'), items);
  assert.deepEqual(searchCards(items, 'NOTES   learning', 'en'), items);
  assert.deepEqual(searchCards(items, 'notes   thrEE', 'en'), [first]);
  assert.deepEqual(searchCards(items, '要点', 'en'), []);
  assert.deepEqual(searchCards([first], '笔记 要点', 'zh-CN'), [first]);
  assert.deepEqual(marketCardRef('demo', 'idea', first), {
    v: 1,
    registry: 'demo',
    kind: 'idea',
    source: 'ideas',
    slug: 'reading',
    version: '1.0.0',
  });
  for (const id of [
    'pet/pets/pup',
    'theme/theme/sea',
    'idea/source/target/extra',
    'idea/source/..',
  ])
    assert.equal(marketCardRef('demo', 'idea', { ...first, id }), undefined);
  assert.equal(marketCardRef('demo', 'pet', { ...first, id: 'pet/pets/pup' }), undefined);
});
