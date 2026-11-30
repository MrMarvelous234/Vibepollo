// Named override profiles for a paired client. The host keeps `config_overrides`
// as the effective map; while a profile is active its entry mirrors that map.
// Property names come from user input ("__proto__" is a legal profile name), so
// objects are built with Object.fromEntries and spread, never `obj[name] = value`.

export const MAX_OVERRIDE_PROFILES = 16;
export const MAX_PROFILE_NAME_BYTES = 64;

export type OverrideMap = Record<string, unknown>;
export type OverrideProfiles = Record<string, OverrideMap>;

export interface ProfileState {
  configOverrides: OverrideMap;
  overrideProfiles: OverrideProfiles;
  activeOverrideProfile: string;
}

export type ProfileNameProblem = 'empty' | 'control' | 'untrimmed' | 'too_long' | 'duplicate';
export type ProfileProblem = ProfileNameProblem | 'limit' | 'missing';
export type ProfileResult =
  | { ok: true; state: ProfileState }
  | { ok: false; problem: ProfileProblem };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

// JSON round trip also copies reactive proxies, which structuredClone rejects.
function cloneValue<T>(value: T): T {
  return value !== null && typeof value === 'object'
    ? (JSON.parse(JSON.stringify(value)) as T)
    : value;
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function profileNames(profiles: OverrideProfiles | undefined): string[] {
  return Object.keys(profiles ?? {}).sort(compareNames);
}

export function cleanOverrideMap(overrides: OverrideMap | undefined): OverrideMap {
  return Object.fromEntries(
    Object.entries(overrides ?? {})
      .filter(([key, value]) => key.trim() && value !== undefined && value !== null)
      .map(([key, value]) => [key, cloneValue(value)]),
  );
}

export function cloneProfiles(profiles: OverrideProfiles | undefined): OverrideProfiles {
  return Object.fromEntries(
    Object.entries(profiles ?? {}).map(([name, map]) => [name, cloneValue(map ?? {})]),
  );
}

export function profileNameProblem(
  name: string,
  existing: Iterable<string> = [],
  ignore = '',
): ProfileNameProblem | null {
  if (!name.trim()) return 'empty';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'control';
  if (name !== name.trim()) return 'untrimmed';
  if (new TextEncoder().encode(name).length > MAX_PROFILE_NAME_BYTES) return 'too_long';
  for (const other of existing) {
    if (other === name && other !== ignore) return 'duplicate';
  }
  return null;
}

// Mirrors the host's load rules: bad entries are skipped, never thrown on.
export function normalizeServerProfiles(
  rawProfiles: unknown,
  rawActive: unknown,
): Pick<ProfileState, 'overrideProfiles' | 'activeOverrideProfile'> {
  const entries = isRecord(rawProfiles)
    ? Object.entries(rawProfiles)
        .filter(([name, map]) => isRecord(map) && profileNameProblem(name) === null)
        .sort(([left], [right]) => compareNames(left, right))
        .slice(0, MAX_OVERRIDE_PROFILES)
        .map(([name, map]) => [name, cloneValue(map as OverrideMap)] as const)
    : [];
  const overrideProfiles: OverrideProfiles = Object.fromEntries(entries);
  const activeOverrideProfile =
    typeof rawActive === 'string' && hasOwn(overrideProfiles, rawActive) ? rawActive : '';
  return { overrideProfiles, activeOverrideProfile };
}

// The edited map is authoritative for the active profile; its stored entry lags
// until the user switches away or saves.
export function settleProfiles(state: ProfileState): OverrideProfiles {
  const profiles = Object.fromEntries(
    Object.entries(state.overrideProfiles ?? {}).map(([name, map]) => [
      name,
      cleanOverrideMap(map),
    ]),
  );
  const active = state.activeOverrideProfile;
  return active && hasOwn(profiles, active)
    ? { ...profiles, ...Object.fromEntries([[active, cleanOverrideMap(state.configOverrides)]]) }
    : profiles;
}

export function profileStateFromServer(
  rawProfiles: unknown,
  rawActive: unknown,
  configOverrides: OverrideMap | undefined,
): Pick<ProfileState, 'overrideProfiles' | 'activeOverrideProfile'> {
  const normalized = normalizeServerProfiles(rawProfiles, rawActive);
  return {
    overrideProfiles: settleProfiles({
      configOverrides: configOverrides ?? {},
      ...normalized,
    }),
    activeOverrideProfile: normalized.activeOverrideProfile,
  };
}

function ok(state: ProfileState): ProfileResult {
  return { ok: true, state };
}

function fail(problem: ProfileProblem): ProfileResult {
  return { ok: false, problem };
}

function addProblem(state: ProfileState, name: string): ProfileProblem | null {
  const names = Object.keys(state.overrideProfiles);
  if (names.length >= MAX_OVERRIDE_PROFILES) return 'limit';
  return profileNameProblem(name, names);
}

// Switching keeps the edits made so far in the profile being left. An empty name
// detaches: the effective overrides stay as ordinary per-device overrides.
export function selectProfile(state: ProfileState, name: string): ProfileResult {
  const stashed = settleProfiles(state);
  if (!name) {
    return ok({
      configOverrides: cloneValue(state.configOverrides),
      overrideProfiles: stashed,
      activeOverrideProfile: '',
    });
  }
  if (!hasOwn(stashed, name)) return fail('missing');
  return ok({
    configOverrides: cloneValue(stashed[name]!),
    overrideProfiles: stashed,
    activeOverrideProfile: name,
  });
}

// Saves the current overrides under a new name and makes it the active profile.
export function createProfile(state: ProfileState, name: string): ProfileResult {
  const problem = addProblem(state, name);
  if (problem) return fail(problem);
  const stashed = settleProfiles(state);
  return ok({
    configOverrides: cloneValue(state.configOverrides),
    overrideProfiles: {
      ...stashed,
      ...Object.fromEntries([[name, cleanOverrideMap(state.configOverrides)]]),
    },
    activeOverrideProfile: name,
  });
}

// Copies `source` (as currently edited) and switches to the copy.
export function duplicateProfile(state: ProfileState, source: string, name: string): ProfileResult {
  const stashed = settleProfiles(state);
  if (!hasOwn(stashed, source)) return fail('missing');
  const problem = addProblem(state, name);
  if (problem) return fail(problem);
  return selectProfile(
    {
      ...state,
      overrideProfiles: {
        ...stashed,
        ...Object.fromEntries([[name, cloneValue(stashed[source]!)]]),
      },
    },
    name,
  );
}

export function renameProfile(state: ProfileState, from: string, to: string): ProfileResult {
  const stashed = settleProfiles(state);
  if (!hasOwn(stashed, from)) return fail('missing');
  const problem = profileNameProblem(to, Object.keys(stashed), from);
  if (problem) return fail(problem);
  return ok({
    configOverrides: cloneValue(state.configOverrides),
    overrideProfiles: Object.fromEntries(
      Object.entries(stashed).map(([name, map]) => [name === from ? to : name, map]),
    ),
    activeOverrideProfile: state.activeOverrideProfile === from ? to : state.activeOverrideProfile,
  });
}

// Deleting the active profile detaches it and keeps its overrides on the device.
export function deleteProfile(state: ProfileState, name: string): ProfileResult {
  const stashed = settleProfiles(state);
  if (!hasOwn(stashed, name)) return fail('missing');
  return ok({
    configOverrides: cloneValue(state.configOverrides),
    overrideProfiles: Object.fromEntries(Object.entries(stashed).filter(([key]) => key !== name)),
    activeOverrideProfile: state.activeOverrideProfile === name ? '' : state.activeOverrideProfile,
  });
}

// Keys written next to the full-record payload. A device that never had a profile
// sends nothing, so its save request keeps its previous shape.
export function profilePayloadFields(
  state: ProfileState,
  hadProfiles = false,
): Record<string, unknown> {
  const profiles = settleProfiles(state);
  const hasProfiles = Object.keys(profiles).length > 0;
  if (!hasProfiles && !state.activeOverrideProfile && !hadProfiles) return {};
  return {
    override_profiles: hasProfiles ? profiles : null,
    active_override_profile: hasProfiles ? state.activeOverrideProfile : '',
  };
}

function canonicalMap(map: OverrideMap): [string, unknown][] {
  return Object.entries(map).sort(([left], [right]) => compareNames(left, right));
}

export function serializeProfiles(profiles: OverrideProfiles | undefined): string {
  return JSON.stringify(
    profileNames(profiles).map((name) => [name, canonicalMap(profiles?.[name] ?? {})]),
  );
}

function comparableProfileState(state: ProfileState, omit: string): string {
  const profiles = Object.fromEntries(
    Object.entries(settleProfiles(state)).filter(([name]) => name !== omit),
  );
  return JSON.stringify([serializeProfiles(profiles), state.activeOverrideProfile]);
}

// Three-way merge of the profile collection and the active selection as one unit.
// When the same profile stays active everywhere its map is merged key by key by
// the caller, so it is left out of the comparison. Returns null on a conflict.
export function mergeProfileState(
  origin: ProfileState,
  local: ProfileState,
  latest: ProfileState,
): Pick<ProfileState, 'overrideProfiles' | 'activeOverrideProfile'> | null {
  const sameActive =
    origin.activeOverrideProfile === local.activeOverrideProfile &&
    origin.activeOverrideProfile === latest.activeOverrideProfile;
  const omit = sameActive ? origin.activeOverrideProfile : '';
  const originKey = comparableProfileState(origin, omit);
  const localChanged = comparableProfileState(local, omit) !== originKey;
  const latestChanged = comparableProfileState(latest, omit) !== originKey;
  if (
    localChanged &&
    latestChanged &&
    comparableProfileState(local, omit) !== comparableProfileState(latest, omit)
  ) {
    return null;
  }
  const chosen = localChanged ? local : latest;
  return {
    overrideProfiles: settleProfiles(chosen),
    activeOverrideProfile: chosen.activeOverrideProfile,
  };
}
