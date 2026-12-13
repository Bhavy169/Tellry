// Chrome sync for preferences: off unless turned on, and then only the preferences preferences.js
// marks for sync (voices, models, speed, reading options). Saved local servers only if also chosen,
// on each computer, and then without keys and with addresses as serverAddress gives them. Never API
// keys, usage, reading positions, the voice in use, hardware choices or the spending limit in the
// synced preferences: usage counts (usage-share.js) and encrypted API keys (key-sync.js), when chosen,
// travel in items of their own, and only while this sync is on.
//
// While off, chrome.storage.sync is never read or written. When on, the synced copy is one item,
// SYNC_ITEM, in chrome.storage.sync:
//   { v: 1, rev: 12, at: 1796300000000, prefs: { 'path': value, … },
//     servers?: { profiles: [{ id, name, baseUrl, model, voice, voices, blend? }] } }
// and this computer keeps, in chrome.storage.local under SYNC_STATE_KEY, whether sync is on (and for
// servers), and the preferences and servers as last agreed (`base`, `baseServers`). Each reconcile
// compares this computer's preferences and the synced ones with that base, setting by setting (the
// server list counts as one setting):
//   - changed here only: sent; changed elsewhere only: taken; changed in both: the synced one wins,
//     so every computer settles on the same value.
// A synced value is checked like a backup's before it's used. Settings a newer Tellry adds to the
// synced copy, and values this version can't read, are kept when writing it; a copy written in a
// newer format is left alone.
//
// Every reconcile runs under SYNC_LOCK, so the service worker and settings pages take turns. What
// it takes goes into the settings with one updateSettingsAndKeys (settings.js), compare-and-set: a
// setting is taken only if it still holds the value the merge was worked out from, so an edit made
// on a settings page meanwhile is kept, and sent by the next reconcile. Taking servers forgets, in
// the same hold, the key of every saved server they move to another endpoint, add or remove
// (bindServerKeys); while the keys are locked the vault notes them as gone, and while they can't be
// read at all, servers wait (`held: 'unreadable'`) and preferences are still taken.
//
// A reconcile that fails (Chrome sync unavailable or refusing the write, or the settings here not
// taking the synced values) leaves what was agreed where it was, so nothing is lost, and counts the
// failures in a row (`failures`); the service worker tries again after retryAfter(state) minutes,
// longer each time, rather than waiting for the next change.

import {
  readPreferences, checkPreferences, applyPreferences, preferencePaths, oversizedInstructions,
  readServers, checkServers, applyServers, MAX_SERVERS,
} from './preferences.js';
import { getSettings, updateSettingsAndKeys, originsFor } from './settings.js';
import { syncProfiles } from './local-profiles.js';
import { SecretsUnreadableError } from './secrets.js';
import { withLock, defaultLocks } from './locks.js';

export const SYNC_ITEM = 'narroPrefs'; // chrome.storage.sync
export const SYNC_STATE_KEY = 'prefSync'; // chrome.storage.local
export const SYNC_LOCK = 'narro-sync';
/** The chrome.alarms name the service worker tries a failed reconcile again with. */
export const SYNC_RETRY_ALARM = 'narro-sync-retry';
// Minutes before trying again after 1, 2, 3… failures in a row.
const RETRY_MINUTES = [1, 2, 5, 15, 30, 60];
export const SYNC_VERSION = 1;
// Local only. Earlier clients recorded omitted fields as agreed even on a partial write.
const BASE_VERSION = 1;
/** chrome.storage.sync.QUOTA_BYTES_PER_ITEM, for when the area doesn't say. */
const DEFAULT_ITEM_QUOTA = 8192;

export class SyncError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    Object.assign(this, extra);
  }
}

// Compares values as JSON with object keys in a fixed order, so the order settings were written in
// never makes two equal sets of preferences look different (and cause a write).
const canonical = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
const same = (a, b) => canonical(a) === canonical(b);
const quotaOf = (sync) => sync.QUOTA_BYTES_PER_ITEM || DEFAULT_ITEM_QUOTA;
const utf8 = new TextEncoder();
const bytes = (text) => utf8.encode(text).byteLength;
/** A server list, or undefined for none: an empty list never travels, so it can't empty another computer's. */
const serverList = (profiles) => (Array.isArray(profiles) && profiles.length ? profiles : undefined);

// --- State on this computer -------------------------------------------------------------------------

function cleanState(raw) {
  const state = {
    baseVersion: raw?.baseVersion === BASE_VERSION ? BASE_VERSION : 0,
    pendingServerUpload: false,
    enabled: false, servers: false, base: null, baseServers: null, syncedAt: 0, error: null, failures: 0, left: [], unsent: 0, held: null, needsAccess: null,
  };
  if (!raw || typeof raw !== 'object') return state;
  state.enabled = raw.enabled === true;
  state.servers = state.enabled && raw.servers === true;
  if (raw.base && typeof raw.base === 'object') state.base = checkPreferences(raw.base, 'sync').values;
  if (Array.isArray(raw.baseServers)) state.baseServers = serverList(checkServers({ profiles: raw.baseServers }).profiles) ?? null;
  state.pendingServerUpload = state.servers && !state.baseServers && raw.pendingServerUpload === true;
  if (Number.isFinite(raw.syncedAt)) state.syncedAt = raw.syncedAt;
  if (typeof raw.error === 'string') state.error = raw.error;
  if (state.error && Number.isInteger(raw.failures) && raw.failures > 0) state.failures = raw.failures;
  if (raw.held === 'unreadable') state.held = 'unreadable';
  if (Array.isArray(raw.left)) state.left = raw.left.filter((path) => typeof path === 'string' && (path === 'servers' || preferencePaths('sync').includes(path)));
  if (state.servers && Number.isInteger(raw.unsent) && raw.unsent > 0) state.unsent = raw.unsent;
  if (Array.isArray(raw.needsAccess?.origins)) {
    state.needsAccess = { engine: 'localServer', origins: raw.needsAccess.origins.filter((origin) => typeof origin === 'string') };
  }
  return state;
}

async function readState(local) {
  return cleanState((await local.get(SYNC_STATE_KEY))[SYNC_STATE_KEY]);
}

// An older client removed these fields from the item but saved its local values as the base.
// The prior agreement can't be reconstructed, even if a second computer has filled the gap.
function migrateBase(state, settings) {
  if (state.baseVersion === BASE_VERSION) return;
  state.baseVersion = BASE_VERSION;
  if (!state.enabled) return;
  // The old 4,000-character check also dropped longer instructions without marking them left.
  const missing = oversizedInstructions(settings, 4000).filter((path) => state.base?.[path] === undefined);
  state.left = [...new Set([...state.left, ...missing])];
  if (!state.left.length) return;
  state.base = agreedPreferences(state.base ?? {}, state.left, {});
  if (state.left.includes('servers')) state.baseServers = null;
}

// The failures in a row once a reconcile ends with `error` (none: back to 0).
const failuresAfter = (previous, error) => (error ? Math.min((previous.error ? previous.failures : 0) + 1, 1000) : 0);

/**
 * Minutes until a failed reconcile is tried again, by the sync state as stored (SYNC_STATE_KEY), or
 * null when there's nothing to try again: sync off, in step, or a copy from a newer Tellry (which
 * waits for an update here).
 */
export function retryAfter(rawState) {
  const state = cleanState(rawState);
  if (!state.enabled || !state.error || state.error === 'newer-version') return null;
  return RETRY_MINUTES[Math.min(Math.max(state.failures, 1), RETRY_MINUTES.length) - 1];
}

async function saveState(local, state, previous) {
  if (previous && same(state, previous)) return;
  await local.set({ [SYNC_STATE_KEY]: state });
}

/**
 * Whether sync is on (and for saved servers), when it last agreed, and any problem: `error` is
 * 'newer-version' (another computer's Tellry is newer), 'quota' (Chrome refused the write: too
 * many, or too large), 'unavailable', or 'settings' (the synced values couldn't be saved here).
 * `left` lists changes held back by size limits ('servers', or preference paths), including
 * ones that now fit but haven't made it through a retry yet.
 * `unsent` counts saved servers sync can't carry as they're saved (an address without http://,
 * say), which stay on this computer.
 * `held: 'unreadable'` says saved servers wait because the API keys can't be read.
 * `needsAccess: { engine, origins }` says the server in use moved to a host Chrome hasn't given
 * access to.
 */
export async function syncStatus(local) {
  const { enabled, servers, syncedAt, error, left, unsent, held, needsAccess } = await readState(local);
  return { enabled, servers, syncedAt, error, left, unsent, held, needsAccess };
}

// --- The synced copy ---------------------------------------------------------------------------------

/** The synced item, sorted into: absent, newer (don't touch), or ours with checked prefs and servers. */
function readRemote(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.v) || raw.v < 1) return { kind: 'absent', raw: null, prefs: {}, servers: undefined };
  if (raw.v > SYNC_VERSION) return { kind: 'newer', raw };
  return {
    kind: 'ours',
    raw,
    prefs: checkPreferences(raw.prefs, 'sync').values,
    servers: raw.servers === undefined ? undefined : serverList(checkServers(raw.servers).profiles),
  };
}

/**
 * A settings object's synced preferences, and saved servers if `servers`, with `unsent`: how many
 * saved servers sync can't carry as they're saved (readServers leftOut), which stay here. `agreed`:
 * the server list as last agreed (see serversHere); kept with the rest, for takeIntoSettings.
 */
function readHere(settings, remote, servers, agreed = null) {
  const prefs = readPreferences(settings, 'sync');
  // A legacy value above today's limit stays local. Leave the other computer's value alone
  // on the wire too, even when publishing a change to another preference.
  const tooLong = oversizedInstructions(settings);
  for (const path of tooLong) if (Object.hasOwn(remote.prefs, path)) prefs[path] = remote.prefs[path];
  if (!servers) return { prefs, tooLong, servers: undefined, unsent: 0, agreed: null };
  const here = serversHere(settings, agreed);
  return { prefs, tooLong, servers: here.list, unsent: here.leftOut.length, agreed };
}

// The saved servers as the settings page would list them (the server in use is one of them): the
// list to sync, and those it can't carry as they're saved. A server it can't carry that was synced
// (in `agreed`, the list as last agreed) goes as it was agreed, in its place: an edit here that sync
// can't carry (an address without http://, say) is neither sent nor taken as a deletion.
function serversHere(settings, agreed = null) {
  const hasProfiles = Array.isArray(settings.localServerProfiles) && settings.localServerProfiles.length > 0;
  const hasServer = typeof settings.localServer?.baseUrl === 'string' && settings.localServer.baseUrl !== '';
  if (!hasProfiles && !hasServer) return { list: undefined, leftOut: [] };
  const copy = structuredClone(settings);
  syncProfiles(copy);
  const { profiles, leftOut } = readServers(copy);
  if (!leftOut.length || !agreed?.length) return { list: serverList(profiles), leftOut };
  const sendable = new Map(profiles.map((p) => [p.id, p]));
  const asAgreed = new Map(agreed.map((p) => [p.id, p]));
  const list = [];
  for (const raw of copy.localServerProfiles) {
    const id = raw?.id;
    if (list.length === MAX_SERVERS || typeof id !== 'string' || list.some((p) => p.id === id)) continue;
    const server = sendable.get(id) ?? (leftOut.includes(raw) ? asAgreed.get(id) : undefined);
    if (server) list.push(server);
  }
  return { list: serverList(list), leftOut };
}
const serversOf = (settings, agreed) => serversHere(settings, agreed).list;

/**
 * The item to write: the merged preferences (and servers) over whatever the synced copy holds that
 * this version doesn't know or can't read, the revision moved on. If it's too large for one sync
 * item, leave out changes to servers first, then the largest text or array changes. Keep any
 * previous values in the item so other computers don't keep putting them back.
 */
function itemToWrite(remote, merged, servers, keep, now, quota) {
  const known = new Set(preferencePaths('sync'));
  const unknown = {};
  const rawPrefs = remote.raw?.prefs && typeof remote.raw.prefs === 'object' ? remote.raw.prefs : {};
  for (const [path, value] of Object.entries(rawPrefs)) if (!known.has(path)) unknown[path] = value;
  const prefs = { ...unknown, ...merged, ...keep };
  const item = { ...(remote.raw ?? {}), v: SYNC_VERSION, rev: (Number.isInteger(remote.raw?.rev) ? remote.raw.rev : 0) + 1, at: now, prefs };
  if (servers !== undefined) item.servers = { profiles: servers };
  const size = () => bytes(SYNC_ITEM + JSON.stringify(item));
  const left = [];
  if (size() <= quota) return { item, left };
  const omit = (target, path, prior) => {
    if (prior === undefined) delete target[path];
    else if (bytes(JSON.stringify(prior)) < bytes(JSON.stringify(target[path]))) target[path] = prior;
    else return; // Reverting an unchanged or smaller value would make no room.
    left.push(path);
  };
  if (servers !== undefined) omit(item, 'servers', remote.raw?.servers);
  const bySize = Object.keys(merged)
    .filter((path) => (typeof merged[path] === 'string' || Array.isArray(merged[path])) && !(path in keep))
    .map((path) => ({ path, size: bytes(JSON.stringify(merged[path])) }))
    .sort((a, b) => b.size - a.size);
  for (const { path } of bySize) {
    if (size() <= quota) break;
    omit(prefs, path, rawPrefs[path]);
  }
  return size() <= quota ? { item, left } : { item: null, left };
}

// A partial write agrees only the values that made it into the item. In particular, a field
// never sent or seen in sync has no base yet.
function agreedPreferences(merged, left, prior) {
  if (!left.length) return merged;
  const agreed = { ...merged };
  for (const path of left) {
    if (path === 'servers') continue;
    if (Object.hasOwn(prior, path)) agreed[path] = prior[path];
    else delete agreed[path];
  }
  return agreed;
}

async function publish(sync, remote, { prefs, servers, keep, now, pending, tooLong }) {
  const serversChanged = servers !== undefined && !same(servers, remote.servers);
  if (remote.kind === 'ours' && same(remote.prefs, prefs) && !serversChanged) {
    return { sent: false, error: null, left: tooLong };
  }
  // Preserve even an unreadable remote value when this computer's instructions can't travel.
  const raw = remote.raw?.prefs ?? {};
  for (const path of tooLong) if (Object.hasOwn(raw, path)) keep[path] = raw[path];
  const { item, left } = itemToWrite(remote, prefs, servers, keep, now, quotaOf(sync));
  left.push(...tooLong);
  // Fitting this time doesn't mean Chrome has accepted the write. Keep earlier omissions
  // pending until sent or already present in the synced copy.
  const failed = (error) => {
    const stillPending = pending.filter((path) => path === 'servers' ? serversChanged : !same(prefs[path], remote.prefs[path]));
    // Before the first agreement, distinguish a refused server upload from an ordinary first
    // pull. Keep this local and separate from `left`, which reports size omissions.
    return { sent: false, error, pendingServerUpload: serversChanged, left: [...new Set([...stillPending, ...left])] };
  };
  if (!item) return failed('quota');
  // Only the unsent fields differ. Don't write a new revision for the same content.
  if (remote.kind === 'ours' && same(remote.raw.prefs, item.prefs) && same(remote.raw.servers, item.servers)) {
    return { sent: false, error: null, left };
  }
  try {
    await sync.set({ [SYNC_ITEM]: item });
    return { sent: true, error: null, left };
  } catch (error) {
    // Quota or rate limit: not retried here; the service worker tries again later (retryAfter).
    return failed(/quota|MAX_WRITE/i.test(error?.message ?? '') ? 'quota' : 'unavailable');
  }
}

/**
 * Takes synced preferences, and a synced server list (replacing this computer's), into the settings,
 * each only if it still holds what `here` read: { applied: paths, servers: taken?, movedTo: origins
 * the server in use moved to, if it's the voice in use, else null, held: 'unreadable' | null }.
 * Keys never come from sync; a server moved, added or removed loses its key in the same hold.
 */
async function takeIntoSettings(values, servers, here) {
  const result = { applied: [], servers: false, movedTo: null, held: null };
  if (!Object.keys(values).length && !servers) return result;
  const take = (withServers) => updateSettingsAndKeys((settings) => {
    result.applied = [];
    result.servers = false;
    result.movedTo = null;
    const now = readPreferences(settings, 'sync');
    for (const [path, value] of Object.entries(values)) {
      if (!same(now[path], here.prefs[path])) continue; // changed here meanwhile: sent next time
      applyPreferences(settings, { [path]: value });
      result.applied.push(path);
    }
    if (withServers && same(serversOf(settings, here.agreed), here.servers)) {
      const before = settings.localServer?.baseUrl;
      syncProfiles(settings);
      // Servers sync can't carry as they're saved were never sent as they are here, so the synced
      // list says nothing about them: they stay as saved, keys and all (in place of a synced one with
      // the same id, or added), and so does the server in use if it's one of them.
      const { leftOut } = readServers(settings);
      const inUse = { id: settings.activeLocalProfile, server: settings.localServer };
      applyServers(settings, { profiles: servers, active: settings.activeLocalProfile }, { replace: true });
      for (const kept of leftOut) {
        const at = settings.localServerProfiles.findIndex((p) => p.id === kept.id);
        if (at === -1) settings.localServerProfiles.push(kept);
        else settings.localServerProfiles[at] = kept;
      }
      if (leftOut.some((p) => p.id === inUse.id)) {
        settings.activeLocalProfile = inUse.id;
        settings.localServer = inUse.server;
      }
      result.servers = true;
      if (settings.engine === 'localServer' && settings.localServer.baseUrl !== before) result.movedTo = originsFor(settings, 'localServer');
    }
  }, { bindServerKeys: true });
  try {
    await take(!!servers);
  } catch (error) {
    if (!(error instanceof SecretsUnreadableError) || !servers) throw error;
    // The keys can't be read, so a moved server's key can't be forgotten: servers wait.
    await take(false);
    result.held = 'unreadable';
  }
  return result;
}

const mergeValue = (mine, theirs, agreed, unsent = false) => {
  if (theirs === undefined || same(mine, theirs)) return mine;
  // A first upload may have failed or left this field out. Another computer filling the gap with its
  // own value cannot establish what we last agreed or erase our pending edit.
  if (unsent && agreed === undefined && mine !== undefined) return mine;
  if (same(mine, agreed)) return theirs; // changed elsewhere only
  if (same(theirs, agreed)) return mine; // changed here only
  return theirs; // changed in both: the synced one wins everywhere
};

/**
 * The three-way merge: for each preference, this computer's value, the synced one, and the last
 * agreed. A value missing from the synced copy (an older Tellry's copy) leaves this computer's.
 */
export function mergePreferences(here, synced, base, left = []) {
  const merged = {};
  for (const path of preferencePaths('sync')) {
    const value = mergeValue(here[path], synced[path], base?.[path], left.includes(path));
    if (value !== undefined) merged[path] = value;
  }
  return merged;
}

/** Synced values this version can't read, for settings not changed here: kept as they are when writing. */
function unreadable(remote, here, base) {
  const keep = {};
  const rawPrefs = remote.kind === 'ours' && remote.raw.prefs && typeof remote.raw.prefs === 'object' ? remote.raw.prefs : {};
  for (const path of preferencePaths('sync')) {
    if (Object.hasOwn(rawPrefs, path) && !Object.hasOwn(remote.prefs, path) && same(here[path], base?.[path])) keep[path] = rawPrefs[path];
  }
  return keep;
}

const asked = async (hasAccess, origins) => !!(hasAccess && (await hasAccess(origins).catch(() => false)));

// --- Turning sync on and off -----------------------------------------------------------------------

/**
 * Turns sync on, or changes whether saved servers sync too (`servers`, off by default, this
 * computer only). If preferences (or servers) are already synced from another computer and differ
 * from this computer's, `prefer` must say which to keep: 'this-computer' (send these) or 'synced'
 * (take those); without it this throws SyncError code 'choose', with `synced: { count, servers, at }`
 * to show. Throws SyncError 'newer-version' if the synced copy is from a newer Tellry.
 */
export function enableSync({ local, sync, prefer, servers = false, hasAccess = null, now = Date.now(), locks = defaultLocks() }) {
  return withLock(SYNC_LOCK, async () => {
    const previous = await readState(local);
    const remote = readRemote((await sync.get(SYNC_ITEM))[SYNC_ITEM]);
    if (remote.kind === 'newer') throw new SyncError('newer-version', 'Preferences were synced by a newer version of Tellry. Update Tellry on this computer first.');
    const settings = await getSettings();
    migrateBase(previous, settings);
    const here = readHere(settings, remote, servers, previous.enabled && previous.servers ? previous.baseServers : null);
    const theirServers = servers ? remote.servers : undefined;
    const differs = remote.kind === 'ours' && (Object.entries(remote.prefs).some(([path, value]) => !same(here.prefs[path], value))
      || (theirServers !== undefined && here.servers !== undefined && !same(here.servers, theirServers)));
    if (differs && prefer !== 'this-computer' && prefer !== 'synced') {
      throw new SyncError('choose', 'Preferences are already synced from another computer. Choose which to keep.', {
        synced: {
          count: Object.keys(remote.prefs).length,
          servers: theirServers?.length ?? 0,
          at: Number.isFinite(remote.raw.at) ? remote.raw.at : 0,
        },
      });
    }
    const keepThis = remote.kind !== 'ours' || (differs && prefer === 'this-computer');
    // Taking: the synced values for everything they hold, this computer's for anything else.
    const prefs = keepThis ? here.prefs : mergePreferences(here.prefs, remote.prefs, here.prefs);
    const list = keepThis ? here.servers : mergeValue(here.servers, theirServers, here.servers);
    let needsAccess = null;
    let held = null;
    if (!keepThis) {
      const take = Object.fromEntries(Object.entries(prefs).filter(([path, value]) => !same(here.prefs[path], value)));
      const takeServers = list !== undefined && !same(here.servers, list) ? list : null;
      // A setting changed here while this ran keeps that value, and counts as changed here: the next
      // reconcile sends it.
      const taken = await takeIntoSettings(take, takeServers, here);
      held = taken.held;
      if (taken.movedTo && !(await asked(hasAccess, taken.movedTo))) needsAccess = { engine: 'localServer', origins: taken.movedTo };
    }
    const keep = keepThis ? {} : unreadable(remote, here.prefs, here.prefs);
    const { error, left, pendingServerUpload = false } = await publish(sync, remote, {
      prefs, servers: list, keep, now, pending: previous.left, tooLong: here.tooLong,
    });
    // Choosing this computer's settings can't make an unsent change the new baseline.
    const prior = { ...previous.base, ...remote.prefs };
    const base = error ? prior : agreedPreferences(prefs, left, prior);
    const baseServers = error || left.includes('servers') ? theirServers ?? here.agreed : list;
    const state = {
      baseVersion: BASE_VERSION, enabled: true, servers, base, baseServers: servers && !held ? baseServers ?? null : null,
      pendingServerUpload: !baseServers && pendingServerUpload,
      syncedAt: error || left.length ? previous.syncedAt : now, error, failures: failuresAfter(previous.enabled ? previous : { error: null }, error), left,
      unsent: here.unsent, held, needsAccess,
    };
    await saveState(local, state, null);
    return { enabled: true, servers, error, left, unsent: here.unsent, held, needsAccess };
  }, locks);
}

/**
 * Turns sync off on this computer. With `forget`, the synced copy is removed from Chrome sync too
 * (other computers that still sync will send theirs again).
 */
export function disableSync({ local, sync, forget = false, locks = defaultLocks() }) {
  return withLock(SYNC_LOCK, async () => {
    if (forget) await sync.remove(SYNC_ITEM);
    await local.set({ [SYNC_STATE_KEY]: cleanState(null) });
    return { enabled: false };
  }, locks);
}

// --- Keeping in step -----------------------------------------------------------------------------

/**
 * Brings this computer's preferences (and servers, if chosen) and the synced copy into step, if
 * sync is on; with sync off it returns at once without touching chrome.storage.sync. Writes only
 * what differs, so two computers settle after one write each, and a reconcile with nothing new
 * writes nothing.
 *
 * @param {object} options
 * @param {(origins: string[]) => Promise<boolean>} [options.hasAccess]  chrome.permissions.contains.
 * @returns {Promise<{ off: true } | { taken: string[], sent: boolean, error: string | null }>}
 */
export function reconcile({ local, sync, hasAccess = null, now = Date.now(), locks = defaultLocks() }) {
  return withLock(SYNC_LOCK, async () => {
    const previous = await readState(local);
    if (!previous.enabled) return { off: true };
    const state = { ...previous };
    let remote;
    try {
      remote = readRemote((await sync.get(SYNC_ITEM))[SYNC_ITEM]);
    } catch {
      state.error = 'unavailable';
      state.failures = failuresAfter(previous, state.error);
      await saveState(local, state, previous);
      return { taken: [], sent: false, error: state.error };
    }
    if (remote.kind === 'newer') {
      state.error = 'newer-version';
      state.failures = 0;
      await saveState(local, state, previous);
      return { taken: [], sent: false, error: state.error };
    }
    if (state.needsAccess && (await asked(hasAccess, state.needsAccess.origins))) state.needsAccess = null;

    const settings = await getSettings();
    migrateBase(state, settings);
    const here = readHere(settings, remote, state.servers, state.baseServers);
    state.unsent = here.unsent;
    const base = state.base ?? here.prefs;
    const merged = mergePreferences(here.prefs, remote.prefs, base, state.left);
    const take = Object.fromEntries(Object.entries(merged).filter(([path, value]) => !same(here.prefs[path], value)));
    const list = state.servers
      ? mergeValue(here.servers, remote.servers, state.baseServers ?? undefined, state.pendingServerUpload || state.left.includes('servers'))
      : undefined;
    const takeServers = list !== undefined && !same(here.servers, list) ? list : null;
    // Everything taken is the synced value, so what's written leaves it as it is. A setting changed
    // here while this ran keeps that value, and the synced one counts as agreed for it (below), so the
    // next reconcile sends the new value rather than taking the old one again.
    let taken;
    try {
      taken = await takeIntoSettings(take, takeServers, here);
    } catch (problem) {
      // Nothing was taken (one write, or none) and nothing is sent: what was agreed stays, so the
      // next try works the same merge out again.
      console.error('Tellry: synced preferences could not be saved here.', problem);
      state.error = 'settings';
      state.failures = failuresAfter(previous, state.error);
      await saveState(local, state, previous);
      return { taken: [], sent: false, error: state.error };
    }
    state.held = taken.held;
    if (taken.movedTo && !(await asked(hasAccess, taken.movedTo))) state.needsAccess = { engine: 'localServer', origins: taken.movedTo };

    const keep = unreadable(remote, here.prefs, base);
    const { sent, error, left, pendingServerUpload = false } = await publish(sync, remote, {
      prefs: merged, servers: list, keep, now, pending: state.left, tooLong: here.tooLong,
    });
    state.error = error;
    state.left = left;
    // What was agreed moves on only as far as the synced copy did: after a failed write, a change
    // made here must still look made here, or the next reconcile would take the older synced value.
    // Servers that wait for the keys keep the last agreed list, so they're taken once they can be.
    state.base = error ? { ...base, ...take } : agreedPreferences(merged, left, state.base ?? {});
    if (state.servers && !state.held && (takeServers || (!error && !left.includes('servers')))) state.baseServers = list ?? null;
    state.pendingServerUpload = !state.baseServers && pendingServerUpload;
    if (!error && !left.length) state.syncedAt = now;
    state.failures = failuresAfter(previous, state.error);
    const takenNames = [...taken.applied, ...(taken.servers ? ['servers'] : [])];
    if (!takenNames.length && !sent && same({ ...state, syncedAt: 0 }, { ...previous, syncedAt: 0 })) return { taken: takenNames, sent: false, error: state.error };
    await saveState(local, state, previous);
    return { taken: takenNames, sent, error: state.error };
  }, locks);
}

/**
 * A reconcile that runs at most once at a time, `delay` ms after the last call, and once more if
 * called again while it ran. For the service worker's storage listener and its start.
 */
export function reconciler(run, { delay = 1000 } = {}) {
  let timer = null;
  let running = false;
  let again = false;
  const start = async () => {
    timer = null;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await run();
    } catch {}
    running = false;
    if (again) {
      again = false;
      schedule();
    }
  };
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(start, delay);
  }
  return schedule;
}
