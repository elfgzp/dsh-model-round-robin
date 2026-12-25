/**
 * Unit tests for `lib/reset-time.js`.
 *
 * The approved recovery-time priority is:
 *
 *   1. `failure.providerRetryAfterMs` — the provider's own numeric hint.
 *   2. The recovery moment in the failure text — ISO 8601 with a timezone, a
 *      local wall-clock stamp, or a relative delay that is only trusted when the
 *      text also says what is being waited for.
 *   3. The caller's default — five hours.
 *
 * Every function is clock-injectable, so no test here touches the wall clock.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_COOLDOWN_MS,
  parseResetAt,
  parseRetryAfterMs,
  resolveCooldownMs,
} from '../lib/reset-time.js';

/** A fixed "now" so every expectation is exact. */
const NOW = Date.parse('2026-12-25T10:00:00Z');

test('DEFAULT_COOLDOWN_MS is five hours', () => {
  assert.equal(DEFAULT_COOLDOWN_MS, 5 * 60 * 60 * 1000);
  assert.equal(DEFAULT_COOLDOWN_MS, 18_000_000);
});

test('parseRetryAfterMs accepts a positive finite number', () => {
  assert.equal(parseRetryAfterMs(1000, NOW), 1000);
  assert.equal(parseRetryAfterMs(60_000, NOW), 60_000);
});

test('parseRetryAfterMs rounds to whole milliseconds', () => {
  assert.equal(parseRetryAfterMs(1000.4, NOW), 1000);
  assert.equal(parseRetryAfterMs(1000.6, NOW), 1001);
});

test('parseRetryAfterMs rejects zero, negative and non-numeric hints', () => {
  // A zero hint must not turn a rate limit into a hot loop.
  assert.equal(parseRetryAfterMs(0, NOW), 0);
  assert.equal(parseRetryAfterMs(-1, NOW), 0);
  assert.equal(parseRetryAfterMs('1000', NOW), 0);
  assert.equal(parseRetryAfterMs(undefined, NOW), 0);
  assert.equal(parseRetryAfterMs(null, NOW), 0);
  assert.equal(parseRetryAfterMs(Number.NaN, NOW), 0);
  assert.equal(parseRetryAfterMs(Number.POSITIVE_INFINITY, NOW), 0);
});

test('parseRetryAfterMs rejects an absurdly large hint', () => {
  // Beyond ten days the value is noise, not a schedule.
  assert.equal(parseRetryAfterMs(11 * 24 * 60 * 60 * 1000, NOW), 0);
  assert.equal(parseRetryAfterMs(10 * 24 * 60 * 60 * 1000, NOW), 10 * 24 * 60 * 60 * 1000);
});

test('parseResetAt reads an ISO 8601 timestamp with a timezone', () => {
  const at = parseResetAt('rate limit resets at 2026-12-25T16:30:00Z', NOW);
  assert.equal(at, Date.parse('2026-12-25T16:30:00Z'));
});

test('parseResetAt reads an ISO 8601 timestamp with a numeric offset', () => {
  const at = parseResetAt('quota resets 2026-12-25T16:30:00+08:00', NOW);
  assert.equal(at, Date.parse('2026-12-25T08:30:00Z'));
});

test('parseResetAt reads a slash-separated local wall-clock stamp', () => {
  // `2026/12/25 16:30` is what one Chinese gateway writes.
  const at = parseResetAt('限流将于 2026/12/25 16:30 恢复', NOW);
  assert.equal(at, new Date(2026, 11, 25, 16, 30, 0).getTime());
});

test('parseResetAt reads a dash-separated local wall-clock stamp', () => {
  const at = parseResetAt('2026-12-25 16:30', NOW);
  assert.equal(at, new Date(2026, 11, 25, 16, 30, 0).getTime());
});

test('parseResetAt reads a local stamp with seconds', () => {
  const at = parseResetAt('2026/12/25 16:30:45', NOW);
  assert.equal(at, new Date(2026, 11, 25, 16, 30, 45).getTime());
});

test('parseResetAt reads a relative delay when the text names the wait', () => {
  assert.equal(parseResetAt('please wait 180s before retrying', NOW), NOW + 180_000);
  assert.equal(parseResetAt('hold on for 5 minutes', NOW), NOW + 5 * 60_000);
  assert.equal(parseResetAt('retry after 2 hours', NOW), NOW + 2 * 60 * 60_000);
});

test('parseResetAt reads a relative delay with Chinese recovery wording', () => {
  const at = parseResetAt('请等待 30 分钟后重试', NOW);
  assert.equal(at, NOW + 30 * 60_000);
});

test('parseResetAt reads a Chinese delay in seconds', () => {
  assert.equal(parseResetAt('请等待 30 秒后重试', NOW), NOW + 30_000);
});

test('parseResetAt reads a Chinese delay in hours', () => {
  assert.equal(parseResetAt('5 小时后恢复', NOW), NOW + 5 * 60 * 60_000);
});

test('parseResetAt reads a Chinese delay in milliseconds', () => {
  assert.equal(parseResetAt('请于 500 毫秒后重试', NOW), NOW + 500);
});

test('parseResetAt ignores a Chinese calendar date that carries no delay', () => {
  // "12月25日" is a calendar date, not a duration. Parsing it as one would
  // invent a countdown the provider never promised, so "日" and "天" must
  // stay out of the unit table.
  assert.equal(parseResetAt('限流将于 12月25日 恢复', NOW), 0);
});

test('parseResetAt ignores a relative delay without recovery wording', () => {
  // "timeout after 15s" is an elapsed duration, not a recovery schedule.
  assert.equal(parseResetAt('request timeout after 15s', NOW), 0);
  assert.equal(parseResetAt('upstream timed out after 15 seconds', NOW), 0);
});

test('parseResetAt returns 0 when the text carries no usable timing', () => {
  assert.equal(parseResetAt('no timing here at all', NOW), 0);
  assert.equal(parseResetAt('', NOW), 0);
  assert.equal(parseResetAt(undefined, NOW), 0);
  assert.equal(parseResetAt(null, NOW), 0);
  assert.equal(parseResetAt(12345, NOW), 0);
});

test('resolveCooldownMs prefers the provider hint over the text', () => {
  const ms = resolveCooldownMs(
    {
      providerRetryAfterMs: 60_000,
      message: 'rate limit resets at 2026-12-25T16:30:00Z',
    },
    DEFAULT_COOLDOWN_MS,
    NOW,
  );
  assert.equal(ms, 60_000);
});

test('resolveCooldownMs falls back to the text when there is no provider hint', () => {
  const ms = resolveCooldownMs(
    { message: 'rate limit resets at 2026-12-25T16:30:00Z' },
    DEFAULT_COOLDOWN_MS,
    NOW,
  );
  assert.equal(ms, Date.parse('2026-12-25T16:30:00Z') - NOW);
});

test('resolveCooldownMs falls back to the default when nothing is usable', () => {
  assert.equal(resolveCooldownMs({ message: 'boom' }, DEFAULT_COOLDOWN_MS, NOW), DEFAULT_COOLDOWN_MS);
  assert.equal(resolveCooldownMs({}, DEFAULT_COOLDOWN_MS, NOW), DEFAULT_COOLDOWN_MS);
  assert.equal(resolveCooldownMs(undefined, DEFAULT_COOLDOWN_MS, NOW), DEFAULT_COOLDOWN_MS);
});

test('resolveCooldownMs honours a custom default', () => {
  assert.equal(resolveCooldownMs({ message: 'boom' }, 1234, NOW), 1234);
});

test('resolveCooldownMs uses the default when the recovery moment is in the past', () => {
  // "already recovered" must not become a zero-length cooldown.
  const ms = resolveCooldownMs(
    { message: 'rate limit resets at 2026-12-25T09:00:00Z' },
    DEFAULT_COOLDOWN_MS,
    NOW,
  );
  assert.equal(ms, DEFAULT_COOLDOWN_MS);
});
