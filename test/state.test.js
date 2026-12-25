/**
 * Unit tests for `lib/state.js`.
 *
 * The cooldown state lives in its own JSON file so it can survive a restart
 * without pretending to be a user preference. The file is written atomically
 * (temp file in the same directory, then `rename`) and is read tolerantly: a
 * missing, empty, truncated or hand-mangled file yields an empty state instead
 * of an exception.
 *
 * Every test uses a fresh temp directory, so nothing here touches the real
 * DSH home.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  STATE_FILE_NAME,
  clearCooldowns,
  emptyState,
  modelKey,
  normalizeState,
  readState,
  resolveDshHome,
  statePath,
  writeState,
} from '../lib/state.js';

/** A fresh, isolated directory for one test. */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-round-robin-state-'));
}

/** A valid state with one cooling model. */
function sampleState() {
  return {
    version: 1,
    models: {
      'p1/m1': {
        cooldownUntil: 1_700_000_000_000,
        failures: 2,
        code: 'RATE_LIMIT',
        message: 'rate limited',
        updatedAt: 1_699_999_000_000,
      },
    },
  };
}

test('modelKey joins the provider and the model with a slash', () => {
  assert.equal(modelKey('p1', 'm1'), 'p1/m1');
});

test('emptyState returns a fresh empty state', () => {
  const state = emptyState();
  assert.equal(state.version, 1);
  assert.deepEqual(state.models, {});
  // Each call returns a new object, never a shared one.
  assert.notEqual(emptyState().models, state.models);
});

test('resolveDshHome prefers an explicit DSH_HOME', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '/tmp/some-home' }), '/tmp/some-home');
});

test('resolveDshHome trims the configured value', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '  /tmp/some-home  ' }), '/tmp/some-home');
});

test('resolveDshHome falls back to the home directory', () => {
  const resolved = resolveDshHome({});
  assert.ok(resolved.endsWith('/.dsh'));
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }).endsWith('/.dsh'), true);
});

test('statePath points at the state file inside the DSH home', () => {
  assert.equal(statePath({ DSH_HOME: '/tmp/some-home' }), join('/tmp/some-home', STATE_FILE_NAME));
});

test('normalizeState keeps the usable records', () => {
  const state = normalizeState(sampleState());
  assert.equal(state.version, 1);
  assert.equal(state.models['p1/m1'].cooldownUntil, 1_700_000_000_000);
  assert.equal(state.models['p1/m1'].failures, 2);
  assert.equal(state.models['p1/m1'].code, 'RATE_LIMIT');
  assert.equal(state.models['p1/m1'].message, 'rate limited');
});

test('normalizeState returns an empty state for a non-object', () => {
  assert.deepEqual(normalizeState(null), emptyState());
  assert.deepEqual(normalizeState(undefined), emptyState());
  assert.deepEqual(normalizeState('text'), emptyState());
  assert.deepEqual(normalizeState(42), emptyState());
});

test('normalizeState returns an empty state when models is not an object', () => {
  assert.deepEqual(normalizeState({ models: 'nope' }), emptyState());
  assert.deepEqual(normalizeState({ models: null }), emptyState());
});

test('normalizeState skips the records without a usable expiry', () => {
  const state = normalizeState({
    models: {
      'a/b': { cooldownUntil: 'not a number' },
      'c/d': null,
      'e/f': { cooldownUntil: -5 },
      'g/h': { cooldownUntil: 12345 },
    },
  });
  assert.deepEqual(Object.keys(state.models), ['g/h']);
});

test('normalizeState fills the defaults for a partial record', () => {
  const state = normalizeState({ models: { 'p1/m1': { cooldownUntil: 12345 } } });
  assert.equal(state.models['p1/m1'].failures, 1);
  assert.equal(state.models['p1/m1'].code, 'UNKNOWN');
  assert.equal(state.models['p1/m1'].message, '');
  assert.equal(state.models['p1/m1'].updatedAt, 0);
});

test('normalizeState drops unknown fields', () => {
  const state = normalizeState({
    models: { 'p1/m1': { cooldownUntil: 12345, somethingElse: 'x' } },
  });
  assert.equal('somethingElse' in state.models['p1/m1'], false);
});

test('readState returns an empty state when the file does not exist', () => {
  const dir = tempDir();
  assert.deepEqual(readState({ path: join(dir, 'missing.json') }), emptyState());
});

test('readState tolerates a corrupted file', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeFileSync(file, '{ this is not json', 'utf8');
  assert.deepEqual(readState({ path: file }), emptyState());
});

test('readState tolerates an empty file', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeFileSync(file, '', 'utf8');
  assert.deepEqual(readState({ path: file }), emptyState());
});

test('readState reads back what writeState stored', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  assert.equal(writeState(sampleState(), { path: file }), true);

  const state = readState({ path: file });
  assert.equal(state.models['p1/m1'].failures, 2);
  assert.equal(state.models['p1/m1'].code, 'RATE_LIMIT');
});

test('writeState creates the missing directories', () => {
  const dir = tempDir();
  const file = join(dir, 'nested', 'deeper', STATE_FILE_NAME);
  assert.equal(writeState(sampleState(), { path: file }), true);
  assert.equal(existsSync(file), true);
});

test('writeState leaves no temp file behind', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeState(sampleState(), { path: file });

  const leftovers = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('writeState replaces the previous content atomically', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeState(sampleState(), { path: file });
  writeState(emptyState(), { path: file });

  assert.deepEqual(readState({ path: file }), emptyState());
  assert.equal(readdirSync(dir).length, 1);
});

test('writeState reports a failure instead of throwing', () => {
  // The parent path is a file, so the directory cannot be created.
  const dir = tempDir();
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x', 'utf8');
  assert.equal(writeState(sampleState(), { path: join(blocker, STATE_FILE_NAME) }), false);
});

test('clearCooldowns clears every model when no key is given', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeState(
    {
      version: 1,
      models: {
        'p1/m1': { cooldownUntil: 1, failures: 1 },
        'p2/m2': { cooldownUntil: 1, failures: 1 },
      },
    },
    { path: file },
  );

  const state = clearCooldowns({ path: file });
  assert.deepEqual(state.models, {});
  // The change is on disk too, so a restart does not resurrect it.
  assert.deepEqual(readState({ path: file }).models, {});
});

test('clearCooldowns clears only the named model', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeState(
    {
      version: 1,
      models: {
        'p1/m1': { cooldownUntil: 1, failures: 1 },
        'p2/m2': { cooldownUntil: 1, failures: 1 },
      },
    },
    { path: file },
  );

  const state = clearCooldowns({ key: 'p1/m1', path: file });
  assert.deepEqual(Object.keys(state.models), ['p2/m2']);
  assert.deepEqual(Object.keys(readState({ path: file }).models), ['p2/m2']);
});

test('clearCooldowns on a missing file yields an empty state', () => {
  const dir = tempDir();
  assert.deepEqual(clearCooldowns({ path: join(dir, 'missing.json') }), emptyState());
});

test('the cooldown state survives a restart', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeState(sampleState(), { path: file });

  // A "restart" is a fresh read of the same file.
  const afterRestart = readState({ path: file });
  assert.equal(afterRestart.models['p1/m1'].cooldownUntil, 1_700_000_000_000);
  assert.equal(afterRestart.models['p1/m1'].failures, 2);
});

test('the state file holds valid JSON', () => {
  const dir = tempDir();
  const file = join(dir, STATE_FILE_NAME);
  writeState(sampleState(), { path: file });

  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(parsed.version, 1);
  assert.ok(parsed.models['p1/m1']);
});
