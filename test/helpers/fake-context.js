/**
 * A fake Cordis context, faithful enough to drive the `llm/stream` waterfall.
 *
 * The waterfall semantics are copied from the real `@deepseek-ai/cordis`:
 * listeners run outermost-first and a listener that does not call `next()`
 * vetoes the rest of the chain, including the built-in behavior. Getting this
 * wrong would hide the very class of bug these tests exist to catch.
 *
 * The fake `llm` service routes its own calls back through the waterfall,
 * exactly like the real `LlmRuntime.streamWithRegistration` does. That is
 * what makes the plugin's re-entry behaviour observable: a request the plugin
 * dispatches travels through the plugin's own listener again.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Collect every chunk of an async iterable. */
export async function collect(iterable) {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

/**
 * A fake `llm` service.
 *
 * `script` decides what a call returns. It is either an array of chunks or a
 * function `(options, callIndex) => chunks | Error`.
 *
 * `maxCalls` bounds the number of calls, so a runaway recursion fails the
 * test instead of exhausting the heap. It can also be set on the returned
 * object afterwards.
 */
export function createLlm(script, options = {}) {
  const calls = [];
  const llm = {
    calls,
    /** The context the calls travel through; set by the caller. */
    _ctx: undefined,
    maxCalls: options.maxCalls,
    stream(requestOptions) {
      const index = calls.length;
      calls.push(requestOptions);
      if (llm.maxCalls !== undefined && index >= llm.maxCalls) {
        throw new Error(`llm.stream call limit of ${llm.maxCalls} exceeded`);
      }
      const result = typeof script === 'function' ? script(requestOptions, index) : script;
      const inner = (async function* () {
        if (result instanceof Error) throw result;
        for (const chunk of result ?? []) yield chunk;
      })();
      // The real runtime dispatches through the waterfall, so a plugin that
      // listens on `llm/stream` sees its own requests too.
      const ctx = llm._ctx;
      if (ctx === undefined) return inner;
      return ctx._waterfall(requestOptions, () => inner);
    },
  };
  if (options.resolveModelInfo) llm.resolveModelInfo = options.resolveModelInfo;
  return llm;
}

/**
 * A fake Cordis context.
 *
 * @param {object} [options] - the context options.
 * @param {object} [options.llm] - the `llm` service.
 * @param {object} [options.sessions] - the `sessions` service.
 * @returns {object} the context, with a `_waterfall` helper on it.
 */
export function createContext(options = {}) {
  const hooks = [];
  const warnings = [];
  /** How many times the `llm/stream` listeners were entered. */
  const stats = { listenerCalls: 0, nextCalls: 0 };

  const ctx = {
    logger: {
      info: () => {},
      warn: (...args) => warnings.push(args),
      error: (...args) => warnings.push(args),
    },
    get(name) {
      if (name === 'llm') return options.llm;
      if (name === 'sessions') return options.sessions;
      return undefined;
    },
    on(event, handler) {
      if (event !== 'llm/stream') return () => {};
      hooks.push(handler);
      return () => {
        const index = hooks.indexOf(handler);
        if (index !== -1) hooks.splice(index, 1);
      };
    },
    effect(fn) {
      fn();
    },
    plugin(service) {
      return service;
    },
    _warnings: warnings,
    _stats: stats,
  };

  /**
   * Run the waterfall exactly like the real Cordis does.
   *
   * @param {object} requestOptions - the request options.
   * @param {Function} inner - the innermost handler.
   * @returns {AsyncIterable<object>} the chunk stream.
   */
  ctx._waterfall = (requestOptions, inner) => {
    let index = 0;
    const dispatch = () => {
      const hook = hooks[index++];
      if (hook === undefined) return inner();
      stats.listenerCalls += 1;
      let called = false;
      const next = () => {
        if (called) throw new Error('next() called multiple times');
        called = true;
        stats.nextCalls += 1;
        return dispatch();
      };
      return hook(requestOptions, next);
    };
    return dispatch();
  };

  if (options.llm !== undefined) options.llm._ctx = ctx;

  return ctx;
}

/**
 * An isolated DSH home, so a test never touches the real one.
 *
 * @returns {{home: string, cleanup: () => void}} the temporary home.
 */
export function createTempHome() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-round-robin-home-'));
  return { home, cleanup: () => {} };
}

/**
 * Build a plugin config whose fields behave like the Host's volatile
 * references: every field is read through `.get()`.
 *
 * @param {object} values - the plain values.
 * @returns {object} the config.
 */
export function createConfig(values) {
  const config = {};
  for (const [key, value] of Object.entries(values)) {
    config[key] = { get: () => value };
  }
  return config;
}

/** A terminal frame that reports a failure. */
export function errorFrame(code, message, extra = {}) {
  return {
    type: 'finish',
    reason: { kind: 'error', failure: { code, message, ...extra } },
  };
}

/** A terminal frame that reports success. */
export function stopFrame() {
  return { type: 'finish', reason: { kind: 'stop' } };
}
