import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

import {
  MAX_OVERRIDE_PROFILES,
  cleanOverrideMap,
  createProfile,
  deleteProfile,
  duplicateProfile,
  mergeProfileState,
  normalizeServerProfiles,
  profileNameProblem,
  profileNames,
  profilePayloadFields,
  profileStateFromServer,
  renameProfile,
  selectProfile,
  settleProfiles,
  type ProfileResult,
  type ProfileState,
} from '../utils/clientOverrideProfiles.ts';
import * as overrideProfiles from '../utils/clientOverrideProfiles.ts';

const state = (
  configOverrides: Record<string, unknown>,
  profiles: Record<string, Record<string, unknown>>,
  active = '',
): ProfileState => ({
  configOverrides,
  overrideProfiles: profiles,
  activeOverrideProfile: active,
});

function accepted(result: ProfileResult): ProfileState {
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as { ok: true; state: ProfileState }).state;
}

function rejected(result: ProfileResult): string {
  assert.equal(result.ok, false);
  return (result as { ok: false; problem: string }).problem;
}

test('names follow the host limits: 1..64 bytes, no control characters, already trimmed', () => {
  assert.equal(profileNameProblem('Gaming'), null);
  assert.equal(profileNameProblem(''), 'empty');
  assert.equal(profileNameProblem('   '), 'empty');
  assert.equal(profileNameProblem('a\u001fb'), 'control');
  assert.equal(profileNameProblem('a\u007fb'), 'control');
  assert.equal(profileNameProblem('a\tb'), 'control');
  assert.equal(profileNameProblem(' Gaming'), 'untrimmed');
  assert.equal(profileNameProblem('Gaming '), 'untrimmed');
  assert.equal(profileNameProblem('a'.repeat(64)), null);
  assert.equal(profileNameProblem('a'.repeat(65)), 'too_long');
  // The limit counts UTF-8 bytes, not characters: 21 x 3 bytes = 63, 22 x 3 bytes = 66.
  assert.equal(profileNameProblem('€'.repeat(21)), null);
  assert.equal(profileNameProblem('€'.repeat(22)), 'too_long');
  assert.equal(profileNameProblem('Gaming', ['Movie', 'Gaming']), 'duplicate');
  assert.equal(profileNameProblem('Gaming', ['Movie', 'Gaming'], 'Gaming'), null);
  assert.equal(profileNameProblem('gaming', ['Gaming']), null);
});

test('server data is read defensively: bad types, names and counts are skipped', () => {
  for (const raw of [undefined, null, 'x', 7, ['a'], true]) {
    assert.deepEqual(normalizeServerProfiles(raw, 'a'), {
      overrideProfiles: {},
      activeOverrideProfile: '',
    });
  }
  const normalized = normalizeServerProfiles(
    { Good: { a: '1' }, Bad: 'text', List: [], Nothing: null, ' padded ': { a: '1' }, '': {} },
    'Bad',
  );
  assert.deepEqual(Object.keys(normalized.overrideProfiles), ['Good']);
  assert.equal(normalized.activeOverrideProfile, '');
  assert.equal(normalizeServerProfiles({ Good: {} }, 5).activeOverrideProfile, '');
  assert.equal(normalizeServerProfiles({ Good: {} }, 'Good').activeOverrideProfile, 'Good');

  const many = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [`p${String(index).padStart(2, '0')}`, {}]),
  );
  const limited = normalizeServerProfiles(many, 'p19');
  assert.equal(Object.keys(limited.overrideProfiles).length, MAX_OVERRIDE_PROFILES);
  assert.equal(limited.activeOverrideProfile, '');
});

test('names that collide with Object.prototype members stay ordinary profile names', () => {
  const parsed = JSON.parse('{"__proto__":{"a":"1"},"constructor":{"b":"2"}}');
  const normalized = normalizeServerProfiles(parsed, '__proto__');
  assert.deepEqual(profileNames(normalized.overrideProfiles), ['__proto__', 'constructor']);
  assert.equal(normalized.activeOverrideProfile, '__proto__');
  assert.equal(Object.getPrototypeOf(normalized.overrideProfiles), Object.prototype);
  const created = accepted(createProfile(state({ c: '3' }, {}), '__proto__'));
  assert.equal(JSON.stringify(created.overrideProfiles), '{"__proto__":{"c":"3"}}');
  const renamed = accepted(renameProfile(created, '__proto__', 'constructor'));
  assert.equal(JSON.stringify(renamed.overrideProfiles), '{"constructor":{"c":"3"}}');
  assert.equal(renamed.activeOverrideProfile, 'constructor');
});

test('the edited map is authoritative for the active profile only', () => {
  const settled = settleProfiles(
    state({ a: '2', gone: null, '': 'x' }, { Gaming: { a: '1' }, Movie: { b: '1' } }, 'Gaming'),
  );
  assert.deepEqual(settled, { Gaming: { a: '2' }, Movie: { b: '1' } });
  assert.deepEqual(settleProfiles(state({ a: '2' }, { Gaming: { a: '1' } }, '')), {
    Gaming: { a: '1' },
  });
  // The server wins on load: the stored entry follows the effective map.
  assert.deepEqual(profileStateFromServer({ Gaming: { a: '1' } }, 'Gaming', { a: '9' }), {
    overrideProfiles: { Gaming: { a: '9' } },
    activeOverrideProfile: 'Gaming',
  });
});

test('selecting another profile stashes the edits into the one being left', () => {
  const start = state({ a: 'edited' }, { Gaming: { a: 'saved' }, Movie: { m: '1' } }, 'Gaming');
  const moved = accepted(selectProfile(start, 'Movie'));
  assert.deepEqual(moved.overrideProfiles, { Gaming: { a: 'edited' }, Movie: { m: '1' } });
  assert.deepEqual(moved.configOverrides, { m: '1' });
  assert.equal(moved.activeOverrideProfile, 'Movie');
  // Loaded maps are copies, so editing the draft cannot change the stored entry.
  moved.configOverrides.m = 'changed';
  assert.equal(moved.overrideProfiles.Movie?.m, '1');

  const detached = accepted(selectProfile(start, ''));
  assert.deepEqual(detached.configOverrides, { a: 'edited' });
  assert.deepEqual(detached.overrideProfiles.Gaming, { a: 'edited' });
  assert.equal(detached.activeOverrideProfile, '');

  assert.equal(rejected(selectProfile(start, 'Nope')), 'missing');
  // Selecting from "no profile" keeps the loose overrides out of every profile.
  const loose = state({ a: 'loose' }, { Movie: { m: '1' } });
  assert.deepEqual(accepted(selectProfile(loose, 'Movie')).overrideProfiles, { Movie: { m: '1' } });
});

test('create saves the current overrides under a new name and activates it', () => {
  const created = accepted(createProfile(state({ a: '1' }, {}), 'Couch'));
  assert.deepEqual(created.overrideProfiles, { Couch: { a: '1' } });
  assert.equal(created.activeOverrideProfile, 'Couch');
  assert.deepEqual(created.configOverrides, { a: '1' });

  const second = accepted(createProfile(created, 'Desk'));
  assert.deepEqual(Object.keys(second.overrideProfiles).sort(), ['Couch', 'Desk']);
  assert.equal(second.activeOverrideProfile, 'Desk');

  assert.equal(rejected(createProfile(created, 'Couch')), 'duplicate');
  assert.equal(rejected(createProfile(created, ' x')), 'untrimmed');
  assert.equal(rejected(createProfile(created, '')), 'empty');

  const full = state(
    {},
    Object.fromEntries(Array.from({ length: MAX_OVERRIDE_PROFILES }, (_, i) => [`p${i}`, {}])),
  );
  assert.equal(rejected(createProfile(full, 'one more')), 'limit');
  assert.equal(
    rejected(duplicateProfile({ ...full, activeOverrideProfile: 'p0' }, 'p0', 'x')),
    'limit',
  );
});

test('duplicate copies the edited profile and switches to the copy', () => {
  const start = state({ a: 'edited' }, { Gaming: { a: 'saved' } }, 'Gaming');
  const copy = accepted(duplicateProfile(start, 'Gaming', 'Gaming 2'));
  assert.deepEqual(copy.overrideProfiles, { Gaming: { a: 'edited' }, 'Gaming 2': { a: 'edited' } });
  assert.equal(copy.activeOverrideProfile, 'Gaming 2');
  assert.deepEqual(copy.configOverrides, { a: 'edited' });
  assert.equal(rejected(duplicateProfile(start, 'Missing', 'x')), 'missing');
  assert.equal(rejected(duplicateProfile(start, 'Gaming', 'Gaming')), 'duplicate');
});

test('rename follows the active profile and rejects collisions', () => {
  const start = state({ a: 'edited' }, { Gaming: { a: 'saved' }, Movie: { m: '1' } }, 'Gaming');
  const renamed = accepted(renameProfile(start, 'Gaming', 'Arcade'));
  assert.deepEqual(renamed.overrideProfiles, { Arcade: { a: 'edited' }, Movie: { m: '1' } });
  assert.equal(renamed.activeOverrideProfile, 'Arcade');
  const other = accepted(renameProfile(start, 'Movie', 'Film'));
  assert.equal(other.activeOverrideProfile, 'Gaming');
  assert.deepEqual(profileNames(other.overrideProfiles), ['Film', 'Gaming']);
  assert.equal(rejected(renameProfile(start, 'Gaming', 'Movie')), 'duplicate');
  assert.equal(rejected(renameProfile(start, 'Nope', 'x')), 'missing');
  assert.deepEqual(accepted(renameProfile(start, 'Gaming', 'Gaming')).overrideProfiles.Gaming, {
    a: 'edited',
  });
});

test('deleting the active profile detaches it and keeps its overrides on the device', () => {
  const start = state({ a: 'edited' }, { Gaming: { a: 'saved' }, Movie: { m: '1' } }, 'Gaming');
  const detached = accepted(deleteProfile(start, 'Gaming'));
  assert.deepEqual(detached.overrideProfiles, { Movie: { m: '1' } });
  assert.equal(detached.activeOverrideProfile, '');
  assert.deepEqual(detached.configOverrides, { a: 'edited' });
  const other = accepted(deleteProfile(start, 'Movie'));
  assert.equal(other.activeOverrideProfile, 'Gaming');
  assert.deepEqual(other.overrideProfiles, { Gaming: { a: 'edited' } });
  assert.equal(rejected(deleteProfile(start, 'Nope')), 'missing');
});

test('payload fields keep the active entry equal to config_overrides', () => {
  assert.deepEqual(profilePayloadFields(state({ a: '1' }, {})), {});
  assert.deepEqual(profilePayloadFields(state({ a: '1' }, {}), true), {
    override_profiles: null,
    active_override_profile: '',
  });
  const fields = profilePayloadFields(
    state({ a: '2', skipped: null }, { Gaming: { a: '1' }, Movie: { m: '1' } }, 'Gaming'),
  );
  assert.deepEqual(fields, {
    override_profiles: { Gaming: { a: '2' }, Movie: { m: '1' } },
    active_override_profile: 'Gaming',
  });
  assert.deepEqual(cleanOverrideMap({ a: '1', b: null, c: undefined, ' ': 'x' }), { a: '1' });
  assert.deepEqual(profilePayloadFields(state({ a: '1' }, { Movie: { m: '1' } }, '')), {
    override_profiles: { Movie: { m: '1' } },
    active_override_profile: '',
  });
});

test('merging with the latest server copy keeps both sides or reports a conflict', () => {
  const origin = state({ a: '1' }, { Gaming: { a: '1' }, Movie: { m: '1' } }, 'Gaming');
  const same = mergeProfileState(origin, origin, origin);
  assert.deepEqual(same, {
    overrideProfiles: { Gaming: { a: '1' }, Movie: { m: '1' } },
    activeOverrideProfile: 'Gaming',
  });

  // Only the host changed: take its profile set and selection.
  const switched = state({ m: '1' }, { Gaming: { a: '1' }, Movie: { m: '1' } }, 'Movie');
  assert.equal(mergeProfileState(origin, origin, switched)?.activeOverrideProfile, 'Movie');

  // Only the editor changed.
  const local = accepted(createProfile(origin, 'Couch'));
  assert.equal(mergeProfileState(origin, local, origin)?.activeOverrideProfile, 'Couch');
  assert.deepEqual(profileNames(mergeProfileState(origin, local, origin)?.overrideProfiles), [
    'Couch',
    'Gaming',
    'Movie',
  ]);

  // Editing the active profile's keys is merged key by key elsewhere.
  const edited = state({ a: '2' }, { Gaming: { a: '1' }, Movie: { m: '1' } }, 'Gaming');
  const hostAddsOther = state(
    { a: '1' },
    { Gaming: { a: '1' }, Movie: { m: '1' }, Z: {} },
    'Gaming',
  );
  assert.deepEqual(
    profileNames(mergeProfileState(origin, edited, hostAddsOther)?.overrideProfiles),
    ['Gaming', 'Movie', 'Z'],
  );

  // The host switched profile while the editor changed its overrides: do not guess.
  assert.equal(mergeProfileState(origin, edited, switched), null);
  // Both sides changed the collection differently.
  assert.equal(mergeProfileState(origin, local, hostAddsOther), null);
});

// DevicesView owns the payload and merge wiring; run its real functions.
const view = readFileSync(new URL('../views/DevicesView.vue', import.meta.url), 'utf8');
const script = view.split('<script setup lang="ts">')[1]!.split('</script>')[0]!;
const parsed = ts.createSourceFile('DevicesView.ts', script, ts.ScriptTarget.Latest, true);
const declarations = parsed.statements
  .filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) ||
      (ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.some(
          (declaration) =>
            ts.isIdentifier(declaration.name) &&
            ['draftScalarKeys', 'PERMISSION_ALL'].includes(declaration.name.text),
        )),
  )
  .map((statement) => statement.getText(parsed))
  .join('\n');
const context = vm.createContext({
  structuredClone,
  toRaw: (value: unknown) => value,
  ...overrideProfiles,
});
vm.runInContext(
  ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
    .outputText,
  context,
);
const call = (name: string, ...arguments_: unknown[]) => context[name](...arguments_);
// Objects built inside the vm context have another realm's prototypes.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const device = (extra: Record<string, unknown> = {}) =>
  call('normalizeDevice', { uuid: 'paired', name: 'Client', perm: 0x071f1f00, ...extra }, 0);

test('a device without profiles saves the same keys as before', () => {
  const current = device({ config_overrides: { a: '1' } });
  const payload = call('updatePayload', current, call('draftFromDevice', current));
  assert.equal('override_profiles' in payload, false);
  assert.equal('active_override_profile' in payload, false);
  assert.deepEqual(plain(payload.config_overrides), { a: '1' });
});

test('saving sends config_overrides, override_profiles and the active name together', () => {
  const current = device({
    config_overrides: { a: '1' },
    override_profiles: { Gaming: { a: '1' }, Movie: { m: '1' } },
    active_override_profile: 'Gaming',
  });
  const draft = call('draftFromDevice', current);
  draft.configOverrides.a = '2';
  const payload = call('updatePayload', current, draft);
  assert.deepEqual(plain(payload.config_overrides), { a: '2' });
  assert.deepEqual(plain(payload.override_profiles), { Gaming: { a: '2' }, Movie: { m: '1' } });
  assert.equal(payload.active_override_profile, 'Gaming');

  // Removing the last profile must reach the host, which clears the whole collection.
  const emptied = call('draftFromDevice', current);
  const state = accepted(deleteProfile(emptied, 'Movie'));
  const clearing = accepted(deleteProfile(state, 'Gaming'));
  Object.assign(emptied, clearing);
  const cleared = call('updatePayload', current, emptied);
  assert.equal(cleared.override_profiles, null);
  assert.equal(cleared.active_override_profile, '');
});

test('a malformed host profile field is skipped instead of breaking the device row', () => {
  const current = device({
    config_overrides: { a: '1' },
    override_profiles: ['not', 'an', 'object'],
    active_override_profile: 7,
  });
  assert.deepEqual(plain(current.override_profiles), {});
  assert.equal(current.active_override_profile, '');
  assert.equal(call('draftFromDevice', current).activeOverrideProfile, '');
});

test('a profile switch made elsewhere conflicts with unsaved override edits only', () => {
  const originDevice = device({
    config_overrides: { a: '1' },
    override_profiles: { Gaming: { a: '1' }, Movie: { m: '1' } },
    active_override_profile: 'Gaming',
  });
  const latestDevice = device({
    config_overrides: { m: '1' },
    override_profiles: { Gaming: { a: '1' }, Movie: { m: '1' } },
    active_override_profile: 'Movie',
  });
  const origin = call('draftFromDevice', originDevice);
  const latest = call('draftFromDevice', latestDevice);

  const renamedOnly = call('cloneDraft', origin);
  renamedOnly.name = 'Renamed locally';
  const merged = call('mergeLatestDraft', origin, renamedOnly, latest);
  assert.equal(merged.conflict, false);
  assert.equal(merged.draft.activeOverrideProfile, 'Movie');
  assert.deepEqual(plain(merged.draft.configOverrides), { m: '1' });
  assert.equal(merged.draft.name, 'Renamed locally');

  const editedOverrides = call('cloneDraft', origin);
  editedOverrides.configOverrides.a = '2';
  assert.equal(call('mergeLatestDraft', origin, editedOverrides, latest).conflict, true);
});
