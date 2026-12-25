/**
 * Cooldown state, persisted on its own.
 *
 * Why a separate file instead of the plugin `Config`:
 *
 * - The priority list and the cooldown bookkeeping change at very different
 *   rates. The list changes when the user rearranges it; the cooldowns change
 *   on every failure. Writing a cooldown through the settings document pushes
 *   a new settings revision, and the host recomputes the whole settings page
 *   (theme and all) on every revision — a visible flash on each failure.
 * - The cooldown is *runtime* state, not configuration. It must survive a
 *   restart without pretending to be a user preference.
 *
 * The file is written atomically (temp file in the same directory, then
 * `rename`), so a crash mid-write can never leave a half-written JSON behind.
 *
 * @module dsh-model-round-robin/state
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

/** File name of the cooldown state inside the DSH home. */
export const STATE_FILE_NAME = 'model-round-robin-state.json';

/** Bumped when the on-disk shape changes in a way an old reader cannot read. */
export const STATE_VERSION = 1;

/**
 * Resolve the DSH home directory.
 *
 * Order mirrors the host's own `resolveDshHome`: an explicit `DSH_HOME` wins,
 * then `~/.dsh`.
 *
 * @param {NodeJS.ProcessEnv} [env] - environment to read.
 * @returns {string} absolute path of the DSH home.
 */
export function resolveDshHome(env = process.env) {
  const configured = env?.DSH_HOME;
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim();
  return join(homedir(), '.dsh');
}

/**
 * Absolute path of the cooldown state file.
 *
 * @param {NodeJS.ProcessEnv} [env] - environment to read.
 * @returns {string} absolute path.
 */
export function statePath(env = process.env) {
  return join(resolveDshHome(env), STATE_FILE_NAME);
}

/**
 * One model's cooldown record.
 *
 * @typedef {object} CooldownEntry
 * @property {number} cooldownUntil - epoch ms when the model becomes usable again.
 * @property {number} failures - consecutive failures recorded for this model.
 * @property {string} code - the failure code of the most recent failure.
 * @property {string} message - the failure text of the most recent failure.
 * @property {number} updatedAt - epoch ms of the most recent bookkeeping write.
 */

/**
 * The whole persisted state.
 *
 * @typedef {object} CooldownState
 * @property {number} version - state schema version.
 * @property {Record<string, CooldownEntry>} models - cooldowns keyed by
 *   `provider/model`.
 */

/**
 * The key one model is addressed by in the state file.
 *
 * @param {string} provider - provider route id.
 * @param {string} model - model id.
 * @returns {string} the `provider/model` key.
 */
export function modelKey(provider, model) {
  return `${provider}/${model}`;
}

/**
 * An empty state.
 *
 * @returns {CooldownState} a fresh, empty state object.
 */
export function emptyState() {
  return { version: STATE_VERSION, models: {} };
}

/**
 * Coerce an arbitrary parsed value into a valid state.
 *
 * A file written by an older version, hand-edited into nonsense, or truncated
 * by a crash must never crash the plugin: unknown fields are dropped and
 * unusable records are skipped.
 *
 * @param {unknown} value - the parsed JSON.
 * @returns {CooldownState} a usable state.
 */
export function normalizeState(value) {
  const state = emptyState();
  if (value === null || typeof value !== 'object') return state;
  const models = /** @type {Record<string, unknown>} */ (value).models;
  if (models === null || typeof models !== 'object') return state;
  for (const [key, entry] of Object.entries(models)) {
    if (entry === null || typeof entry !== 'object') continue;
    const raw = /** @type {Record<string, unknown>} */ (entry);
    const cooldownUntil = Number(raw.cooldownUntil);
    if (!Number.isFinite(cooldownUntil) || cooldownUntil <= 0) continue;
    const failures = Number(raw.failures);
    state.models[key] = {
      cooldownUntil: Math.round(cooldownUntil),
      failures: Number.isFinite(failures) && failures > 0 ? Math.round(failures) : 1,
      code: typeof raw.code === 'string' ? raw.code : 'UNKNOWN',
      message: typeof raw.message === 'string' ? raw.message : '',
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Math.round(Number(raw.updatedAt)) : 0,
    };
  }
  return state;
}

/**
 * Read the persisted state.
 *
 * A missing file is not an error: it simply means "nothing is cooling down".
 *
 * @param {object} [options] - read options.
 * @param {string} [options.path] - file to read; defaults to {@link statePath}.
 * @returns {CooldownState} the state, never throwing.
 */
export function readState(options = {}) {
  const file = options.path ?? statePath();
  try {
    const raw = readFileSync(file, 'utf8');
    return normalizeState(JSON.parse(raw));
  } catch {
    return emptyState();
  }
}

/**
 * Write the state atomically.
 *
 * The temp file is created in the same directory as the target so the final
 * `rename` stays within one filesystem and is therefore atomic.
 *
 * @param {CooldownState} state - the state to persist.
 * @param {object} [options] - write options.
 * @param {string} [options.path] - target file; defaults to {@link statePath}.
 * @returns {boolean} whether the write succeeded.
 */
export function writeState(state, options = {}) {
  const file = options.path ?? statePath();
  const directory = file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')));
  const temp = join(directory, `.${STATE_FILE_NAME}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(temp, file);
    return true;
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      // The temp file may never have been created; nothing to clean up.
    }
    return false;
  }
}

/**
 * Remove every cooldown, optionally limited to one model.
 *
 * @param {object} [options] - clear options.
 * @param {string} [options.key] - the `provider/model` key to clear; omit to clear all.
 * @param {string} [options.path] - state file; defaults to {@link statePath}.
 * @returns {CooldownState} the state after the clear.
 */
export function clearCooldowns(options = {}) {
  const state = readState(options);
  if (options.key === undefined) {
    state.models = {};
  } else {
    delete state.models[options.key];
  }
  writeState(state, options);
  return state;
}
