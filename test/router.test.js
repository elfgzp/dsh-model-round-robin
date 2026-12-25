/**
 * Unit tests for `lib/router.js`.
 *
 * The approved routing rules:
 *
 *   1. The priority list is normalized; physical order is priority.
 *   2. A model in cooldown is skipped entirely.
 *   3. When every model is cooling, only the one whose cooldown expires first
 *      is tried.
 *   4. A cooldown that has expired is no longer cooling, so the higher
 *      priority model is picked up again automatically.
 *   5. A success clears the cooldown and the consecutive failure count; a
 *      failure that recurs after the cooldown expired keeps the history.
 *   6. A provider switch strips `maxTokens` and a `reasoningEffort` the target
 *      model does not declare; the incoming options are never mutated.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPABILITY_FAILURE_CODES,
  ModelRouter,
  adaptOptions,
  isCoolingDown,
  normalizeRoutes,
  planAttempts,
  selectRoute,
} from '../lib/router.js';

/** A fixed "now" so every expectation is exact. */
const NOW = 1_000_000;

const ROUTES = [
  { provider: 'p1', model: 'm1' },
  { provider: 'p2', model: 'm2' },
  { provider: 'p3', model: 'm3' },
];

/** Build a cooldown table entry. */
function entry(cooldownUntil, extra = {}) {
  return { cooldownUntil, failures: 1, code: 'RATE_LIMIT', message: 'limited', updatedAt: 0, ...extra };
}

test('normalizeRoutes drops malformed entries', () => {
  assert.deepEqual(
    normalizeRoutes([
      { provider: 'p1', model: 'm1' },
      null,
      'text',
      42,
      { provider: '', model: 'm2' },
      { provider: 'p3', model: '  ' },
      { provider: 'p4' },
    ]),
    [{ provider: 'p1', model: 'm1' }],
  );
});

test('normalizeRoutes removes duplicates and keeps the first occurrence', () => {
  assert.deepEqual(
    normalizeRoutes([
      { provider: 'p1', model: 'm1' },
      { provider: 'p1', model: 'm1' },
      { provider: 'p2', model: 'm2' },
    ]),
    [
      { provider: 'p1', model: 'm1' },
      { provider: 'p2', model: 'm2' },
    ],
  );
});

test('normalizeRoutes trims strings and keeps a declared reasoning effort', () => {
  assert.deepEqual(
    normalizeRoutes([{ provider: ' p1 ', model: ' m1 ', reasoningEffort: ' high ' }]),
    [{ provider: 'p1', model: 'm1', reasoningEffort: 'high' }],
  );
});

test('normalizeRoutes omits an empty reasoning effort entirely', () => {
  const routes = normalizeRoutes([{ provider: 'p1', model: 'm1', reasoningEffort: '   ' }]);
  assert.deepEqual(routes, [{ provider: 'p1', model: 'm1' }]);
  assert.equal('reasoningEffort' in routes[0], false);
});

test('normalizeRoutes returns an empty list for a non-array', () => {
  assert.deepEqual(normalizeRoutes(undefined), []);
  assert.deepEqual(normalizeRoutes(null), []);
  assert.deepEqual(normalizeRoutes('nope'), []);
});

test('isCoolingDown is false for an unknown model', () => {
  assert.equal(isCoolingDown('p1', 'm1', {}, NOW), false);
});

test('isCoolingDown is true while the cooldown has not expired', () => {
  assert.equal(isCoolingDown('p1', 'm1', { 'p1/m1': entry(NOW + 5000) }, NOW), true);
});

test('isCoolingDown is false once the cooldown has expired', () => {
  // The model became available again on its own.
  assert.equal(isCoolingDown('p1', 'm1', { 'p1/m1': entry(NOW - 1) }, NOW), false);
});

test('selectRoute picks the highest priority model when nothing is cooling', () => {
  const result = selectRoute(ROUTES, {}, NOW);
  assert.deepEqual(result.route, { provider: 'p1', model: 'm1' });
  assert.equal(result.allCooling, false);
  assert.deepEqual(result.skipped, []);
});

test('selectRoute skips a cooling model and picks the next one', () => {
  const result = selectRoute(ROUTES, { 'p1/m1': entry(NOW + 5000) }, NOW);
  assert.deepEqual(result.route, { provider: 'p2', model: 'm2' });
  assert.equal(result.allCooling, false);
  assert.deepEqual(result.skipped, [{ provider: 'p1', model: 'm1' }]);
});

test('selectRoute returns null for an empty priority list', () => {
  const result = selectRoute([], {}, NOW);
  assert.equal(result.route, null);
});

test('selectRoute tries only the earliest-expiring model when all are cooling', () => {
  const result = selectRoute(
    ROUTES,
    {
      'p1/m1': entry(NOW + 9000),
      'p2/m2': entry(NOW + 3000),
      'p3/m3': entry(NOW + 6000),
    },
    NOW,
  );
  // p2/m2 frees up first, so it is the only one tried.
  assert.deepEqual(result.route, { provider: 'p2', model: 'm2' });
  assert.equal(result.allCooling, true);
  assert.equal(result.skipped.length, 3);
});

test('planAttempts lists every model that is not cooling, in priority order', () => {
  const plan = planAttempts(ROUTES, { 'p2/m2': entry(NOW + 5000) }, NOW);
  assert.deepEqual(plan.attempts, [
    { provider: 'p1', model: 'm1' },
    { provider: 'p3', model: 'm3' },
  ]);
  assert.equal(plan.allCooling, false);
});

test('planAttempts returns an empty plan for an empty list', () => {
  const plan = planAttempts([], {}, NOW);
  assert.deepEqual(plan.attempts, []);
  assert.deepEqual(plan.cooling, []);
  assert.equal(plan.allCooling, false);
});

test('adaptOptions returns a new object and never mutates the frozen input', () => {
  const frozen = Object.freeze({
    provider: 'p1',
    model: 'm1',
    maxTokens: 4096,
    reasoningEffort: 'high',
    messages: [1, 2],
  });
  const next = adaptOptions(frozen, { provider: 'p2', model: 'm2' }, { effortsOf: new Set(['low']) });

  assert.notEqual(next, frozen);
  assert.equal(frozen.maxTokens, 4096);
  assert.equal(frozen.reasoningEffort, 'high');
  assert.equal(frozen.provider, 'p1');
  assert.equal('maxTokens' in next, false);
  assert.equal('reasoningEffort' in next, false);
  assert.deepEqual(next.messages, [1, 2]);
});

test('adaptOptions switches the provider and the model', () => {
  const next = adaptOptions({ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm2' });
  assert.equal(next.provider, 'p2');
  assert.equal(next.model, 'm2');
});

test('adaptOptions strips maxTokens on a provider switch', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1', maxTokens: 4096 },
    { provider: 'p2', model: 'm2' },
  );
  assert.equal('maxTokens' in next, false);
});

test('adaptOptions keeps maxTokens when the route is unchanged', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1', maxTokens: 4096 },
    { provider: 'p1', model: 'm1' },
  );
  assert.equal(next.maxTokens, 4096);
});

test('adaptOptions applies the route declaration when the efforts are unknown', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1' },
    { provider: 'p2', model: 'm2', reasoningEffort: 'medium' },
    { effortsOf: null },
  );
  assert.equal(next.reasoningEffort, 'medium');
});

test('adaptOptions keeps the declared effort when the target model supports it', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1' },
    { provider: 'p2', model: 'm2', reasoningEffort: 'medium' },
    { effortsOf: new Set(['low', 'medium']) },
  );
  assert.equal(next.reasoningEffort, 'medium');
});

test('adaptOptions drops the declared effort the target model does not support', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1' },
    { provider: 'p2', model: 'm2', reasoningEffort: 'medium' },
    { effortsOf: new Set(['low']) },
  );
  assert.equal('reasoningEffort' in next, false);
});

test('adaptOptions drops the effort when the target model supports none', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1' },
    { provider: 'p2', model: 'm2', reasoningEffort: 'medium' },
    { effortsOf: new Set() },
  );
  assert.equal('reasoningEffort' in next, false);
});

test('adaptOptions drops a carried-over effort on a provider switch', () => {
  // The caller's effort belonged to the previous model.
  const next = adaptOptions(
    { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
    { provider: 'p2', model: 'm2' },
  );
  assert.equal('reasoningEffort' in next, false);
});

test('adaptOptions keeps the caller effort when the route is unchanged', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
    { provider: 'p1', model: 'm1' },
  );
  assert.equal(next.reasoningEffort, 'high');
});

test('adaptOptions applies the route declaration on an unchanged route', () => {
  const next = adaptOptions(
    { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
    { provider: 'p1', model: 'm1', reasoningEffort: 'low' },
    { effortsOf: new Set(['low']) },
  );
  assert.equal(next.reasoningEffort, 'low');
});

test('CAPABILITY_FAILURE_CODES lists the request-shape rejections', () => {
  assert.ok(CAPABILITY_FAILURE_CODES.has('UNSUPPORTED_REASONING_EFFORT'));
  assert.ok(CAPABILITY_FAILURE_CODES.has('INVALID_MODEL_REASONING'));
  assert.equal(CAPABILITY_FAILURE_CODES.has('RATE_LIMIT'), false);
});

test('ModelRouter records a failure with the default cooldown', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  const recorded = router.recordFailure({ provider: 'p1', model: 'm1' }, { code: 'RATE_LIMIT', message: 'limited' });

  assert.equal(recorded.cooldownUntil, NOW + 5 * 60 * 60 * 1000);
  assert.equal(recorded.failures, 1);
  assert.equal(recorded.code, 'RATE_LIMIT');
  assert.equal(recorded.message, 'limited');
});

test('ModelRouter honours the provider retry hint when recording a failure', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  const recorded = router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'RATE_LIMIT', message: 'limited', providerRetryAfterMs: 60_000 },
  );
  assert.equal(recorded.cooldownUntil, NOW + 60_000);
});

test('ModelRouter skips a cooling model on the next request', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  router.recordFailure({ provider: 'p1', model: 'm1' }, { code: 'RATE_LIMIT', message: 'limited' });
  assert.deepEqual(router.select().route, { provider: 'p2', model: 'm2' });
});

test('ModelRouter returns to the higher priority model once the cooldown expired', () => {
  let clock = NOW;
  const router = new ModelRouter({ routes: ROUTES, now: () => clock });
  router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'RATE_LIMIT', message: 'limited', providerRetryAfterMs: 60_000 },
  );
  assert.deepEqual(router.select().route, { provider: 'p2', model: 'm2' });

  clock = NOW + 60_000;
  // The cooldown expired: the top priority model is picked up again.
  assert.deepEqual(router.select().route, { provider: 'p1', model: 'm1' });
});

test('ModelRouter keeps the failure count and reason when a model fails again', () => {
  let clock = NOW;
  const router = new ModelRouter({ routes: ROUTES, now: () => clock });
  router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'RATE_LIMIT', message: 'first', providerRetryAfterMs: 60_000 },
  );
  clock = NOW + 60_000;
  const again = router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'RATE_LIMIT', message: 'second', providerRetryAfterMs: 60_000 },
  );

  assert.equal(again.failures, 2);
  assert.equal(again.message, 'second');
  assert.equal(again.cooldownUntil, clock + 60_000);
});

test('ModelRouter clears the cooldown and the failure count on a success', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  router.recordFailure({ provider: 'p1', model: 'm1' }, { code: 'RATE_LIMIT', message: 'limited' });

  assert.equal(router.recordSuccess({ provider: 'p1', model: 'm1' }), true);
  assert.equal(router.cooldowns['p1/m1'], undefined);
  assert.deepEqual(router.select().route, { provider: 'p1', model: 'm1' });
});

test('ModelRouter reports that a success cleared nothing when there was no cooldown', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  assert.equal(router.recordSuccess({ provider: 'p1', model: 'm1' }), false);
});

test('ModelRouter ignores a failure for a malformed route', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  assert.equal(router.recordFailure(null, { code: 'X' }), null);
  assert.equal(router.recordFailure({ provider: '', model: 'm1' }, { code: 'X' }), null);
});

test('ModelRouter mirrors every cooldown change to the persistence hook', () => {
  const writes = [];
  const router = new ModelRouter({
    routes: ROUTES,
    now: () => NOW,
    persist: (state) => writes.push(state),
  });

  router.recordFailure({ provider: 'p1', model: 'm1' }, { code: 'RATE_LIMIT', message: 'limited' });
  assert.equal(writes.length, 1);
  assert.ok(writes[0].models['p1/m1']);

  router.recordSuccess({ provider: 'p1', model: 'm1' });
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].models, {});
});

test('ModelRouter survives a failing persistence hook', () => {
  const router = new ModelRouter({
    routes: ROUTES,
    now: () => NOW,
    persist: () => {
      throw new Error('disk full');
    },
  });
  // Persistence is best effort: routing must keep working.
  assert.doesNotThrow(() => router.recordFailure({ provider: 'p1', model: 'm1' }, { code: 'X', message: 'y' }));
  assert.ok(router.cooldowns['p1/m1']);
});

test('ModelRouter clears one cooldown and then all of them', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  router.recordFailure({ provider: 'p1', model: 'm1' }, { code: 'X', message: 'y' });
  router.recordFailure({ provider: 'p2', model: 'm2' }, { code: 'X', message: 'y' });

  assert.equal(router.clear('p1/m1'), true);
  assert.equal(router.cooldowns['p1/m1'], undefined);
  assert.ok(router.cooldowns['p2/m2']);

  assert.equal(router.clear(), true);
  assert.deepEqual(router.cooldowns, {});
  assert.equal(router.clear(), false);
});

test('ModelRouter prunes the cooldowns that have expired', () => {
  let clock = NOW;
  const router = new ModelRouter({ routes: ROUTES, now: () => clock });
  router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'X', message: 'y', providerRetryAfterMs: 1000 },
  );
  router.recordFailure(
    { provider: 'p2', model: 'm2' },
    { code: 'X', message: 'y', providerRetryAfterMs: 5000 },
  );

  clock = NOW + 2000;
  assert.equal(router.prune(), 1);
  assert.equal(router.cooldowns['p1/m1'], undefined);
  assert.ok(router.cooldowns['p2/m2']);
});

test('ModelRouter snapshot reports the remaining time and the cooling flag', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'RATE_LIMIT', message: 'limited', providerRetryAfterMs: 60_000 },
  );
  const snapshot = router.snapshot();

  assert.equal(snapshot.routes.length, 3);
  assert.equal(snapshot.models.length, 1);
  assert.equal(snapshot.models[0].key, 'p1/m1');
  assert.equal(snapshot.models[0].provider, 'p1');
  assert.equal(snapshot.models[0].model, 'm1');
  assert.equal(snapshot.models[0].remainingMs, 60_000);
  assert.equal(snapshot.models[0].cooling, true);
  assert.equal(snapshot.models[0].failures, 1);
});

test('ModelRouter snapshot reports a model with no cooling time', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  router.recordFailure(
    { provider: 'p1', model: 'm1' },
    { code: 'RATE_LIMIT', message: 'limited', providerRetryAfterMs: 1000 },
  );
  const snapshot = router.snapshot();
  assert.equal(snapshot.models[0].remainingMs, 1000);
});

test('ModelRouter setRoutes normalizes the new priority list', () => {
  const router = new ModelRouter({ routes: ROUTES, now: () => NOW });
  const applied = router.setRoutes([{ provider: 'p9', model: 'm9' }, { provider: '', model: 'x' }]);
  assert.deepEqual(applied, [{ provider: 'p9', model: 'm9' }]);
  assert.deepEqual(router.select().route, { provider: 'p9', model: 'm9' });
});
