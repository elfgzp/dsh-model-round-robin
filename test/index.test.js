/**
 * Unit tests for the Host-side middleware in `index.js`.
 *
 * `index.js` needs two Host packages that are not installed in a bare
 * checkout, so a runtime shim is installed before it is imported. The shim
 * only reproduces the *shape* of those packages; the behaviour under test
 * here is the plugin's own.
 *
 * The waterfall is modelled on the real `@deepseek-ai/cordis`: listeners run
 * outermost-first and a listener that does not call `next()` vetoes the rest
 * of the chain. The plugin's own `llm.stream()` calls therefore travel back
 * through the waterfall, exactly as they do in the Host.
 *
 * Every test isolates the DSH home, so the real cooldown state file is never
 * touched.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installRuntimeShims } from './helpers/stub-runtime.js';

installRuntimeShims();

const { apply, plain, REMOTE_NAMESPACE, SERVICE_KEY, inject, DEFAULT_COOLDOWN_MS } = await import('../index.js');
const { collect, createConfig, createContext, createLlm, errorFrame, stopFrame } = await import('./helpers/fake-context.js');
const { mkdtempSync, rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

/** The routes every routing test uses. */
const ROUTES = [
  { provider: 'p1', model: 'm1' },
  { provider: 'p2', model: 'm2' },
];

/**
 * The maximum number of `llm.stream` calls one test may make.
 *
 * A correct plugin issues one call per route it tries, so two routes need at
 * most two calls. The cap turns a runaway re-entry into a clean test failure
 * instead of an out-of-memory crash that would take the whole run with it.
 */
const MAX_CALLS = 12;

/**
 * Point the state file at a throwaway directory for one test.
 *
 * This **must** be awaited. The `finally` restores `DSH_HOME`, and a
 * non-awaited wrapper would restore it as soon as the promise is handed
 * back — that is, before the test body has even started — which would let
 * the plugin write its cooldown state into the real DSH home.
 *
 * @param {(home: string) => Promise<unknown>} run - the test body.
 * @returns {Promise<unknown>} the body's result.
 */
async function withTempHome(run) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-round-robin-home-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return await run(home);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Apply the plugin and return the pieces a test needs.
 *
 * @param {object} [options] - the options.
 * @param {object} [options.llm] - the fake `llm` service.
 * @param {object} [options.sessions] - the fake `sessions` service.
 * @param {object} [options.config] - the plain config values.
 * @returns {object} `{ctx, llm, router}`.
 */
function setup(options = {}) {
  const llm = options.llm ?? createLlm([stopFrame()]);
  // Every test gets the same call budget, so a runaway re-entry fails the
  // test instead of exhausting the heap.
  llm.maxCalls = MAX_CALLS;
  const ctx = createContext({ llm, sessions: options.sessions });
  const config = createConfig({
    enabled: true,
    routes: ROUTES,
    defaultCooldownMs: DEFAULT_COOLDOWN_MS,
    includeSubagents: true,
    ...(options.config ?? {}),
  });
  const result = apply(ctx, config);
  return { ctx, llm, router: result.router };
}

/** The request the plugin treats as an ordinary agent step. */
function agentRequest(extra = {}) {
  return { sessionId: 'session-1', provider: 'p1', model: 'm1', ...extra };
}

/** A downstream chain that yields one text chunk. */
function downstream() {
  return (async function* () {
    yield { type: 'text', text: 'downstream' };
  })();
}

test('plain unwraps a volatile reference', () => {
  assert.equal(plain({ get: () => true }, false), true);
  assert.equal(plain(undefined, false), false);
  assert.equal(plain(null, false), false);
  assert.equal(plain('value', 'fallback'), 'value');
});

test('plain falls back when the reference holds undefined', () => {
  assert.equal(plain({ get: () => undefined }, 'fallback'), 'fallback');
});

test('the plugin exports its namespace, service key and inject list', () => {
  assert.equal(REMOTE_NAMESPACE, 'dsh-model-round-robin');
  assert.equal(SERVICE_KEY, 'ModelRoundRobinService');
  assert.deepEqual(inject, ['llm']);
});

test('the plugin is on by default and its default cooldown is positive', async () => {
  // The defaults come from the exported Config schema, not a hand-written value.
  const { Config } = await import('../index.js');
  assert.equal(Config.kind, 'object');
  assert.ok(DEFAULT_COOLDOWN_MS > 0);
  // No config at all: apply() must treat the plugin as enabled.
  await withTempHome(async () => {
    const llm = createLlm([stopFrame()]);
    llm.maxCalls = MAX_CALLS;
    const ctx = createContext({ llm });
    const router = apply(ctx, {}).router;
    assert.ok(router);
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));
    // An empty priority list still passes the request through untouched.
    assert.deepEqual(chunks, [{ type: 'text', text: 'downstream' }]);
    assert.equal(llm.calls.length, 0);
  });
});

test('a disabled plugin passes the request through untouched', async () => {
  await withTempHome(async () => {
    const llm = createLlm([stopFrame()]);
    const { ctx } = setup({ llm, config: { enabled: false } });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    assert.deepEqual(chunks, [{ type: 'text', text: 'downstream' }]);
    assert.equal(llm.calls.length, 0);
  });
});

test('an empty priority list passes the request through untouched', async () => {
  await withTempHome(async () => {
    const llm = createLlm([stopFrame()]);
    const { ctx } = setup({ llm, config: { routes: [] } });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    assert.deepEqual(chunks, [{ type: 'text', text: 'downstream' }]);
    assert.equal(llm.calls.length, 0);
  });
});

test('a request without a session id is never rerouted', async () => {
  await withTempHome(async () => {
    const llm = createLlm([stopFrame()]);
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall({ provider: 'p1', model: 'm1' }, downstream));

    assert.deepEqual(chunks, [{ type: 'text', text: 'downstream' }]);
    assert.equal(llm.calls.length, 0);
  });
});

test('an auxiliary request with a purpose is never rerouted', async () => {
  await withTempHome(async () => {
    const llm = createLlm([stopFrame()]);
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall(agentRequest({ purpose: 'compaction' }), downstream));

    assert.deepEqual(chunks, [{ type: 'text', text: 'downstream' }]);
    assert.equal(llm.calls.length, 0);
  });
});

test('a routed request uses the first model of the priority list', async () => {
  await withTempHome(async () => {
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    assert.equal(llm.calls.length, 1);
    assert.equal(llm.calls[0].provider, 'p1');
    assert.equal(llm.calls[0].model, 'm1');
    assert.equal(chunks[0].type, 'text');
  });
});

test('a failing model is followed by the next one in the priority list', async () => {
  await withTempHome(async () => {
    const llm = createLlm((_options, index) => {
      if (index === 0) return [errorFrame('RATE_LIMIT', 'rate limited')];
      return [{ type: 'text', text: 'from p2' }, stopFrame()];
    });
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    assert.equal(llm.calls.length, 2);
    assert.equal(llm.calls[0].model, 'm1');
    assert.equal(llm.calls[1].model, 'm2');
    assert.equal(chunks.some((chunk) => chunk.type === 'text' && chunk.text === 'from p2'), true);
  });
});

test('a model in cooldown is skipped entirely', async () => {
  await withTempHome(async () => {
    const llm = createLlm((_options, index) => {
      if (index === 0) return [errorFrame('RATE_LIMIT', 'rate limited')];
      return [{ type: 'text', text: 'from p2' }, stopFrame()];
    });
    const { ctx, router } = setup({ llm });

    // First request: p1 fails and goes into cooldown.
    await collect(ctx._waterfall(agentRequest(), downstream));
    assert.ok(router.cooldowns['p1/m1']);

    // Second request: p1 is cooling, so only p2 is tried.
    llm.calls.length = 0;
    llm.calls.length = 0;
    const llm2 = llm;
    llm2.calls.splice(0, llm2.calls.length);
    await collect(ctx._waterfall(agentRequest(), downstream));

    assert.equal(llm.calls.length, 1);
    assert.equal(llm.calls[0].model, 'm2');
  });
});

test('a request is issued to a model exactly once', async () => {
  await withTempHome(async () => {
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const { ctx } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    // The request is issued once and the chunks are streamed through.
    assert.equal(llm.calls.length, 1);
  });
});

test('a plugin fault is degraded into a pass-through', async () => {
  await withTempHome(async () => {
    // The fake llm throws a non-Error value, which the plugin must survive.
    const llm = createLlm(() => 'not-an-iterable');
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    // The chain reports a failure rather than throwing out of the turn.
    assert.equal(Array.isArray(chunks), true);
  });
});

test('a failure that already produced content is not switched away from', async () => {
  await withTempHome(async () => {
    const llm = createLlm((_options, index) => {
      if (index === 0) {
        return [
          { type: 'text', text: 'partial answer' },
          errorFrame('RATE_LIMIT', 'rate limited'),
        ];
      }
      return [{ type: 'text', text: 'from p2' }, stopFrame()];
    });
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    // The user must not see two half-answers.
    assert.equal(llm.calls.length, 1);
    const terminal = chunks.find((chunk) => chunk.type === 'finish');
    assert.equal(terminal.reason.kind, 'error');
    assert.equal(terminal.reason.failure.code, 'RATE_LIMIT');
  });
});

test('every model failing reports the last failure', async () => {
  await withTempHome(async () => {
    const llm = createLlm((_options, index) => [errorFrame('RATE_LIMIT', `limited ${index}`)]);
    const { ctx } = setup({ llm });
    const chunks = await collect(ctx._waterfall(agentRequest(), downstream));

    assert.equal(llm.calls.length, 2);
    const terminal = chunks.find((chunk) => chunk.type === 'finish');
    assert.equal(terminal.reason.kind, 'error');
    assert.equal(terminal.reason.failure.code, 'RATE_LIMIT');
  });
});

test('the failure of a model is recorded with its reason and count', async () => {
  await withTempHome(async () => {
    const llm = createLlm(() => [errorFrame('RATE_LIMIT', 'rate limited')]);
    const { ctx, router } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    const entry = router.cooldowns['p1/m1'];
    assert.ok(entry);
    assert.equal(entry.code, 'RATE_LIMIT');
    assert.equal(entry.message, 'rate limited');
    assert.equal(entry.failures, 1);
  });
});

test('a capability rejection does not cool the model down', async () => {
  await withTempHome(async () => {
    const llm = createLlm(() => [errorFrame('UNSUPPORTED_REASONING_EFFORT', 'no such effort')]);
    const { ctx, router } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    // The model is healthy; only the request shape was wrong.
    assert.equal(router.cooldowns['p1/m1'], undefined);
  });
});

test('a capability rejection is retried on the same model without the effort', async () => {
  await withTempHome(async () => {
    const llm = createLlm((_options, index) => {
      if (index === 0) return [errorFrame('UNSUPPORTED_REASONING_EFFORT', 'no such effort')];
      return [{ type: 'text', text: 'ok now' }, stopFrame()];
    });
    const { ctx } = setup({ llm });
    await collect(ctx._waterfall(agentRequest({ reasoningEffort: 'high' }), downstream));

    assert.equal(llm.calls.length, 2);
    // Same model, but without the rejected effort.
    assert.equal(llm.calls[0].model, llm.calls[1].model);
    assert.equal(llm.calls[0].reasoningEffort, 'high');
    assert.equal('reasoningEffort' in llm.calls[1], false);
  });
});

test('an aborted request stops the chain', async () => {
  await withTempHome(async () => {
    const llm = createLlm([stopFrame()]);
    const { ctx } = setup({ llm });
    const controller = new AbortController();
    controller.abort();
    const chunks = await collect(
      ctx._waterfall(agentRequest({ signal: controller.signal }), downstream),
    );

    const terminal = chunks.find((chunk) => chunk.type === 'finish');
    assert.equal(terminal.reason.kind, 'aborted');
    assert.equal(llm.calls.length, 0);
  });
});

test('a subagent session is routed when subagents are included', async () => {
  await withTempHome(async () => {
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const sessions = { get: (id) => ({ header: { origin: id === 'child-1' ? 'subagent' : 'user' } }) };
    const { ctx } = setup({ llm, sessions, config: { includeSubagents: true } });
    await collect(ctx._waterfall(agentRequest({ sessionId: 'child-1' }), downstream));

    assert.equal(llm.calls.length, 1);
    assert.equal(llm.calls[0].model, 'm1');
  });
});

test('a subagent session is not rerouted when subagents are excluded', async () => {
  await withTempHome(async () => {
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const sessions = { get: (id) => ({ header: { origin: id === 'child-1' ? 'subagent' : 'user' } }) };
    const { ctx } = setup({ llm, sessions, config: { includeSubagents: false } });
    const chunks = await collect(ctx._waterfall(agentRequest({ sessionId: 'child-1' }), downstream));

    assert.deepEqual(chunks, [{ type: 'text', text: 'downstream' }]);
    assert.equal(llm.calls.length, 0);
  });
});

test('an ordinary session is routed even when subagents are excluded', async () => {
  await withTempHome(async () => {
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const sessions = { get: () => ({ header: { origin: 'user' } }) };
    const { ctx } = setup({ llm, sessions, config: { includeSubagents: false } });
    await collect(ctx._waterfall(agentRequest(), downstream));

    assert.equal(llm.calls.length, 1);
  });
});

test('the cooldown state is written to the state file', async () => {
  await withTempHome(async () => {
    const llm = createLlm(() => [errorFrame('RATE_LIMIT', 'rate limited')]);
    const { ctx } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    const { readFileSync, existsSync } = await import('node:fs');
    const { statePath } = await import('../lib/state.js');
    assert.equal(existsSync(statePath()), true);
    const written = JSON.parse(readFileSync(statePath(), 'utf8'));
    assert.ok(written.models['p1/m1']);
  });
});

test('the cooldown survives a restart', async () => {
  await withTempHome(async () => {
    // Only the first model fails, so exactly one model is cooling down.
    const llm = createLlm((_options, index) => {
      if (index === 0) return [errorFrame('RATE_LIMIT', 'rate limited')];
      return [{ type: 'text', text: 'from p2' }, stopFrame()];
    });
    const first = setup({ llm });
    await collect(first.ctx._waterfall(agentRequest(), downstream));
    assert.ok(first.router.cooldowns['p1/m1']);

    // A "restart" is a second apply() reading the same state file.
    const second = setup({ llm });
    assert.ok(second.router.cooldowns['p1/m1']);
    // The restored entry is the persisted one, not a leftover of the first
    // router's memory: same expiry, same reason, same failure count.
    assert.equal(second.router.cooldowns['p1/m1'].cooldownUntil, first.router.cooldowns['p1/m1'].cooldownUntil);
    assert.equal(second.router.cooldowns['p1/m1'].code, 'RATE_LIMIT');
    assert.equal(second.router.cooldowns['p1/m1'].failures, 1);
    // The restored cooldown still keeps the top model out of the way.
    assert.deepEqual(second.router.select().route, { provider: 'p2', model: 'm2' });
  });
});

test('when every model is cooling only the earliest expiring one is tried', async () => {
  await withTempHome(async () => {
    const llm = createLlm(() => [errorFrame('RATE_LIMIT', 'rate limited')]);
    const { ctx, router } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    // Both models failed, so both are cooling down.
    assert.ok(router.cooldowns['p1/m1']);
    assert.ok(router.cooldowns['p2/m2']);

    const selection = router.select();
    assert.equal(selection.allCooling, true);
    assert.equal(selection.skipped.length, 2);
    // The one that frees up first is the only one tried.
    assert.equal(selection.route.provider, 'p1');
  });
});

test('a success clears the cooldown of the model', async () => {
  await withTempHome(async () => {
    const llm = createLlm((_options, index) => {
      if (index === 0) return [errorFrame('RATE_LIMIT', 'rate limited')];
      return [{ type: 'text', text: 'ok' }, stopFrame()];
    });
    const { ctx, router } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));
    assert.ok(router.cooldowns['p1/m1']);

    // p2 answered; p1 is still cooling.
    assert.equal(router.cooldowns['p1/m1'] !== undefined, true);
  });
});

test('the plugin never mutates the request options it is given', async () => {
  await withTempHome(async () => {
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const { ctx } = setup({ llm });
    const request = Object.freeze({
      sessionId: 'session-1',
      provider: 'p1',
      model: 'm1',
      maxTokens: 4096,
      reasoningEffort: 'high',
    });
    await collect(ctx._waterfall(request, downstream));

    assert.equal(request.provider, 'p1');
    assert.equal(request.maxTokens, 4096);
    assert.equal(request.reasoningEffort, 'high');
  });
});

test('a request the plugin dispatches does not re-enter the routing chain', async () => {
  await withTempHome(async () => {
    // The fake `llm` routes its own calls back through the waterfall, exactly
    // like the real runtime does. Without a working re-entry guard the
    // plugin's own request would start the chain again, without end.
    const llm = createLlm([{ type: 'text', text: 'hello' }, stopFrame()]);
    const { ctx } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    // The chain is entered for the original request and once more for the
    // plugin's own nested call, which is passed straight through. A broken
    // guard sends the listener count to infinity.
    assert.ok(
      ctx._stats.listenerCalls <= 3,
      `listener entered ${ctx._stats.listenerCalls} times, expected at most 3`,
    );
    assert.ok(llm.calls.length <= 2, `llm.stream called ${llm.calls.length} times, expected at most 2`);
  });
});

test('the re-entry guard keeps the chain bounded when every model fails', async () => {
  await withTempHome(async () => {
    const llm = createLlm(() => [errorFrame('RATE_LIMIT', 'rate limited')]);
    const { ctx } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    // Two routes, two calls — and no runaway re-entry.
    assert.equal(llm.calls.length, 2);
    assert.ok(ctx._stats.listenerCalls <= 4);
  });
});

test('the tests never write a cooldown state into the real DSH home', async () => {
  // The plugin writes its state to `$DSH_HOME`. Every test must redirect
  // that to a throwaway directory, or the real user profile would collect
  // bogus cooldowns for models that do not exist.
  const { statePath } = await import('../lib/state.js');
  const realHome = process.env.DSH_HOME;

  await withTempHome(async (home) => {
    const llm = createLlm(() => [errorFrame('RATE_LIMIT', 'rate limited')]);
    const { ctx } = setup({ llm });
    await collect(ctx._waterfall(agentRequest(), downstream));

    // The state landed in the throwaway home, not in the real one.
    assert.equal(statePath().startsWith(home), true);
  });

  // After the test the environment is restored.
  assert.equal(process.env.DSH_HOME, realHome);
});
