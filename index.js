/**
 * dsh-model-round-robin — Host half.
 *
 * What it does, in one paragraph: the user picks several models in a priority
 * list; every model request tries the highest-priority model that is not
 * currently cooling down; when a model fails, the plugin records how long it
 * will be unavailable (from the provider's own hint, from the failure text, or
 * five hours by default) so the next request goes straight to the next model
 * instead of hitting the same wall again. When the model comes back, it is
 * used again automatically.
 *
 * Where it hooks in: `llm/stream`, the waterfall around every streaming model
 * call. That is the lowest common point — in-process subagents and Agent Teams
 * children go through the same call, so one interception covers them all.
 * External CLI backends (for example `subagent_codex`) run outside this
 * process and cannot be covered; the README says so.
 *
 * The plugin is **on by default** and **never blocks a turn**: an empty priority
 * list passes every request through unchanged, and every code path that can
 * fail falls back to letting the request through unchanged.
 *
 * @module dsh-model-round-robin
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import s from '@deepseek-ai/schemastery';

import {
  DEFAULT_COOLDOWN_MS,
  parseResetAt,
  parseRetryAfterMs,
  resolveCooldownMs,
} from './lib/reset-time.js';
import { CAPABILITY_FAILURE_CODES, ModelRouter, adaptOptions, normalizeRoutes } from './lib/router.js';
import {
  clearCooldowns,
  emptyState,
  modelKey,
  readState,
  statePath,
  writeState,
} from './lib/state.js';

/**
 * The Remote namespace the browser half calls. It matches the package name so
 * the client can mount it under a predictable key.
 */
export const REMOTE_NAMESPACE = 'dsh-model-round-robin';

/**
 * Cordis service key of the Remote service.
 */
export const SERVICE_KEY = 'ModelRoundRobinService';

/**
 * The protocol key under which the Remote method marker is stored.
 *
 * `@deepseek-ai/dsh-typert-protocol` stopped exporting the `./remote-methods`
 * subpath, but the protocol itself is unchanged: this string key carrying
 * `{version: 1, methods: [...]}`. The host's own plugins hard-code the same
 * constant.
 */
const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

/**
 * Read a Config value that may be a volatile reference or a plain value.
 *
 * A `.volatile()` field arrives as a reference object `{ get() }`, so
 * `config.enabled === true` is always false and the plugin silently does
 * nothing. Every read goes through this helper.
 *
 * @param {unknown} value - the raw field.
 * @param {unknown} [fallback] - value used when the field is absent.
 * @returns {unknown} the plain value.
 */
export function plain(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'object' && typeof (/** @type {{get?: unknown}} */ (value).get) === 'function') {
    const got = /** @type {{get: () => unknown}} */ (value).get();
    return got === undefined ? fallback : got;
  }
  return value;
}

/**
 * Mark a prototype as carrying Remote methods.
 *
 * @param {object} prototype - the service prototype.
 * @param {string[]} methods - the method names.
 */
function markRemoteMethods(prototype, methods) {
  Object.defineProperty(prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(
        methods.map((method) => Object.freeze({ method, invocation: Object.freeze({ kind: 'direct' }) })),
      ),
    }),
  });
}

/**
 * Module-level bridge between `apply` and the Remote service.
 *
 * A Cordis service class is instantiated with `(ctx)` only — it never receives
 * the plugin's `Config` — so the runtime state has to reach it another way.
 *
 * @type {{router: ModelRouter|null, config: object|null, llm: object|null, logger: object|null}}
 */
let serviceBridge = null;

/**
 * The Host-side Remote service.
 *
 * Every method takes **zero or one** argument, and the argument count is
 * mirrored exactly in the client descriptor. The gateway validates the
 * argument count against the descriptor, so a mismatch rejects every call.
 */
class ModelRoundRobinService extends TypertRemoteService {
  static inject = [];

  /**
   * @param {object} ctx - the owning Cordis context.
   */
  constructor(ctx) {
    super(ctx, SERVICE_KEY, { namespace: REMOTE_NAMESPACE });
    if (serviceBridge === null) throw new Error('model-round-robin: service bridge missing');
    this.router = serviceBridge.router;
    this.config = serviceBridge.config;
    this.llm = serviceBridge.llm;
  }

  /**
   * The current priority list and the cooldown table.
   *
   * @returns {object} a snapshot: `{routes, models, defaults}`.
   */
  snapshot() {
    const current = this.router?.snapshot() ?? { routes: [], models: [] };
    return {
      routes: current.routes,
      models: current.models,
      defaults: {
        defaultCooldownMs: plain(this.config?.defaultCooldownMs, DEFAULT_COOLDOWN_MS),
        includeSubagents: plain(this.config?.includeSubagents, true) !== false,
      },
    };
  }

  /**
   * Replace the priority list.
   *
   * The list lives in the plugin `Config` (the settings page owns it), not in
   * the state file: it is a user preference, and it changes rarely. The
   * router is updated immediately so the change takes effect without waiting
   * for the settings write to come back.
   *
   * @param {Array<{provider: string, model: string}>} routes - the new list.
   * @returns {object} `{ok: true, routes}` or `{ok: false, reason}`.
   */
  setRoutes(routes) {
    if (!Array.isArray(routes)) return { ok: false, reason: 'not-an-array' };
    const normalized = normalizeRoutes(routes);
    try {
      this.router?.setRoutes(normalized);
    } catch (error) {
      return { ok: false, reason: 'write-failed', message: error?.message };
    }
    return { ok: true, routes: normalized };
  }

  /**
   * Clear the cooldown of one model, or of every model.
   *
   * @param {string} [key] - the `provider/model` key; omit to clear all.
   * @returns {object} `{ok: true, cleared}`.
   */
  clearCooldown(key) {
    const wanted = typeof key === 'string' && key !== '' ? key : undefined;
    try {
      const cleared = this.router?.clear(wanted) ?? false;
      clearCooldowns({ key: wanted });
      return { ok: true, cleared };
    } catch (error) {
      return { ok: false, reason: 'write-failed', message: error?.message };
    }
  }

  /**
   * The reasoning efforts one model supports.
   *
   * @param {string} provider - the provider route.
   * @param {string} model - the model id.
   * @returns {Promise<object>} `{ok, efforts, defaultEffort, supported}`.
   */
  async modelEfforts(provider, model) {
    if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') {
      return { ok: false, efforts: [], defaultEffort: null, supported: false, reason: 'bad-request' };
    }
    const llm = this.llm;
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') {
      return { ok: false, efforts: [], defaultEffort: null, supported: false, reason: 'unavailable' };
    }
    try {
      const info = await llm.resolveModelInfo(provider, model);
      const reasoning = info?.reasoning;
      const efforts = Array.isArray(reasoning?.efforts)
        ? reasoning.efforts.map((effort) => ({
          id: effort.id,
          name: effort.name ?? effort.id,
          description: effort.description,
        }))
        : [];
      return {
        ok: true,
        efforts,
        defaultEffort: reasoning?.defaultEffort ?? null,
        supported: reasoning !== undefined,
      };
    } catch (error) {
      return {
        ok: false,
        efforts: [],
        defaultEffort: null,
        supported: false,
        reason: 'error',
        message: error?.message,
      };
    }
  }
}

markRemoteMethods(ModelRoundRobinService.prototype, ['snapshot', 'setRoutes', 'clearCooldown', 'modelEfforts']);

/**
 * Host services this plugin needs. `llm` is required — without it there is
 * nothing to route. Nothing else is hard-required, so the plugin still loads
 * in a slim profile.
 */
export const inject = ['llm'];

/**
 * The plugin configuration.
 *
 * Every field is `.volatile()` so the settings page keeps the row visible, and
 * every read goes through `plain()` so the value is actually seen.
 *
 * The Loader writes a new value into the *same* volatile reference, so these
 * fields are read live on every request rather than snapshotted at startup.
 */
export const Config = s.object({
  /** Master switch. On by default; an empty priority list still passes every request through unchanged. */
  enabled: s.boolean().default(true).description('启用模型循环退避（按优先级跳过冷却中的模型）').volatile(),
  /**
   * The priority list. Physical order is priority: the first entry is tried
   * first, and a model in cooldown is skipped.
   */
  routes: s
    .array(
      s.object({
        provider: s.string().default('').description('provider 路由 id'),
        model: s.string().default('').description('模型 id'),
        reasoningEffort: s.string().default('').description('推理档位（可选，跨 provider 时会校验）'),
      }),
    )
    .default([])
    .description('优先级模型列表，物理顺序即优先级')
    .volatile(),
  /** Fallback cooldown when a failure carries no usable recovery hint. */
  defaultCooldownMs: s
    .number()
    .default(DEFAULT_COOLDOWN_MS)
    .description('默认冷却时长（毫秒）；没有恢复时间时使用，默认 5 小时')
    .volatile(),
  /** Whether in-process subagents and Agent Teams children are routed too. */
  includeSubagents: s.boolean().default(true).description('同时用于子智能体（进程内的子会话与 Agent Teams）').volatile(),
});

/**
 * Plugin entry point.
 *
 * @param {object} ctx - the plugin's Cordis context.
 * @param {object} [pluginConfig] - the resolved plugin configuration.
 */
export function apply(ctx, pluginConfig = {}) {
  const logger = ctx.logger;
  const llm = ctx.get ? ctx.get('llm') : ctx.llm;
  const sessions = ctx.get ? ctx.get('sessions') : undefined;

  /**
   * Whether one session belongs to a subagent.
   *
   * A subagent Session carries `origin: 'subagent'` in its durable header —
   * that is the marker the host itself uses to tell a child from an ordinary
   * conversation. The `sessions` service is optional: when it is unavailable
   * the session is treated as an ordinary one, because not routing a
   * subagent is the safe side of the default.
   *
   * @param {string} sessionId - the session id of the request.
   * @returns {boolean} whether the session is a subagent session.
   */
  function isSubagentSession(sessionId) {
    if (sessions === undefined || typeof sessions.get !== 'function') return false;
    try {
      const session = sessions.get(sessionId);
      return session?.header?.origin === 'subagent';
    } catch {
      return false;
    }
  }

  /**
   * The live configuration.
   *
   * `pluginConfig` holds volatile *references*; the Loader writes new values
   * into those same references, so reading them per request picks up a
   * settings change without restarting the plugin. `plain()` unwraps them.
   */
  const live = {
    get enabled() {
      return plain(pluginConfig?.enabled, true) !== false;
    },
    get routes() {
      return normalizeRoutes(plain(pluginConfig?.routes, []));
    },
    get defaultCooldownMs() {
      const value = Number(plain(pluginConfig?.defaultCooldownMs, DEFAULT_COOLDOWN_MS));
      return Number.isFinite(value) && value > 0 ? Math.round(value) : DEFAULT_COOLDOWN_MS;
    },
    get includeSubagents() {
      return plain(pluginConfig?.includeSubagents, true) !== false;
    },
  };

  // Cooldown state is loaded from its own file, not from the Config: writing
  // it through the settings document would push a settings revision on every
  // failure and make the host recompute the whole settings page each time.
  const persisted = readState();
  const router = new ModelRouter({
    routes: live.routes,
    cooldowns: persisted.models,
    defaultCooldownMs: live.defaultCooldownMs,
    persist: (state) => {
      writeState(state);
    },
  });

  logger?.info?.(
    'model-round-robin: %s (%d route(s), default cooldown %dms, subagents %s, state %s)',
    live.enabled ? 'enabled' : 'disabled',
    live.routes.length,
    live.defaultCooldownMs,
    live.includeSubagents ? 'included' : 'excluded',
    statePath(),
  );

  /**
   * Guards against re-entering our own sub-streams. Every request we dispatch
   * goes through `llm/stream` again; without this the plugin would wrap its
   * own request forever.
   */
  const reentry = new AsyncLocalStorage();

  /**
   * The effort sets of the models we already asked about, so a cross-provider
   * switch does not send an effort the target model does not declare.
   *
   * @type {Map<string, Set<string>|null>}
   */
  const effortCache = new Map();

  /**
   * The reasoning efforts one route's model supports.
   *
   * `null` means "not known" — the request keeps whatever effort the caller
   * asked for. An empty set means "known to support none", in which case the
   * effort field must be dropped: the host rejects an unsupported effort
   * locally, so the request would never leave the machine and the model would
   * look "silently skipped" for no visible reason.
   *
   * @param {object} route - the route.
   * @returns {Promise<Set<string>|null>} the effort set, or `null` when unknown.
   */
  async function effortsOf(route) {
    const key = modelKey(route.provider, route.model);
    if (effortCache.has(key)) return effortCache.get(key) ?? null;
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return null;
    try {
      const info = await llm.resolveModelInfo(route.provider, route.model);
      const efforts = info?.reasoning?.efforts;
      const set = Array.isArray(efforts) ? new Set(efforts.map((effort) => effort.id)) : null;
      effortCache.set(key, set);
      return set;
    } catch {
      // "Could not ask" is not "supports none": leave the field alone.
      return null;
    }
  }

  /**
   * Build the request options for one route.
   *
   * @param {object} options - the original request options.
   * @param {object} route - the target route.
   * @returns {Promise<object>} adapted options.
   */
  async function optionsForRoute(options, route) {
    const efforts = await effortsOf(route);
    return adaptOptions(options, route, { effortsOf: efforts });
  }

  /**
   * The waterfall body: try the routes in priority order.
   *
   * @param {object} options - the original request options.
   * @returns {AsyncIterable<object>} the chunk stream of the route that answered.
   */
  async function* runChain(options) {
    const routes = live.routes;
    if (routes.length === 0) {
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { code: 'NO_ADAPTER', message: '优先级列表为空，没有可用的模型' } },
      };
      return;
    }

    router.setRoutes(routes);
    const plan = router.plan();

    if (plan.allCooling) {
      logger?.info?.(
        'model-round-robin: every model is cooling down; trying only %s/%s',
        plan.attempts[0]?.provider,
        plan.attempts[0]?.model,
      );
    }

    let lastFailure = undefined;

    for (const route of plan.attempts) {
      if (options?.signal?.aborted) {
        yield {
          type: 'finish',
          reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '请求已取消' } },
        };
        return;
      }

      /**
       * Stream one route's answer to the consumer.
       *
       * The chunks are passed through as they arrive — the request is issued
       * exactly once. A failure is only detectable from the terminal frame,
       * so the decision to switch models is made after the frame, never
       * before it.
       */
      const outcome = yield* attempt(options, route);

      if (outcome.ok) {
        router.recordSuccess(route);
        logger?.info?.(
          'model-round-robin: %s/%s answered (skipped %d cooling model(s))',
          route.provider,
          route.model,
          plan.cooling.length,
        );
        return;
      }

      /**
       * A capability rejection means the *request shape* was wrong for this
       * model, not that the model is unavailable. The model is healthy, so it
       * must not be cooled down — the same route is retried once without the
       * offending reasoning effort.
       */
      if (!outcome.ok
        && !outcome.visible
        && CAPABILITY_FAILURE_CODES.has(outcome.failure?.code ?? '')) {
        const withoutEffort = { ...(await optionsForRoute(options, route)) };
        if (withoutEffort.reasoningEffort !== undefined) {
          delete withoutEffort.reasoningEffort;
          logger?.info?.(
            'model-round-robin: %s/%s rejected the reasoning effort; retrying without it',
            route.provider,
            route.model,
          );
          const retried = yield* attemptWith(withoutEffort, route);
          if (retried.ok) {
            router.recordSuccess(route);
            logger?.info?.(
              'model-round-robin: %s/%s answered without a reasoning effort',
              route.provider,
              route.model,
            );
            return;
          }
          outcome.failure = retried.failure;
          outcome.visible = retried.visible;
        }
      }

      // A capability rejection that survived the retry is still not an outage.
      // Cooling the model down would be wrong: it is available, the request
      // just does not fit it.
      if (CAPABILITY_FAILURE_CODES.has(outcome.failure?.code ?? '')) {
        logger?.warn?.(
          'model-round-robin: %s/%s cannot serve this request shape (%s); not cooling it down',
          route.provider,
          route.model,
          outcome.failure?.code,
        );
        lastFailure = outcome.failure;
        continue;
      }

      lastFailure = outcome.failure;
      const entry = router.recordFailure(route, outcome.failure);
      logger?.warn?.(
        'model-round-robin: %s/%s failed (%s); cooling down for %dms',
        route.provider,
        route.model,
        outcome.failure?.code ?? 'UNKNOWN',
        entry ? Math.max(0, entry.cooldownUntil - Date.now()) : live.defaultCooldownMs,
      );

      // Content already reached the user: switching models now would produce
      // two half-answers. Stop here and report the failure.
      if (outcome.visible) {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: outcome.failure },
        };
        return;
      }
    }

    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: lastFailure ?? { code: 'UNKNOWN', message: '所有候选模型均失败' },
      },
    };
  }

  /**
   * Stream one route's answer, yielding every chunk to the consumer.
   *
   * The generator returns its outcome as the return value, so the caller can
   * decide whether to try the next model without a second request ever being
   * issued.
   *
   * @param {object} options - the request options.
   * @param {object} route - the route to use.
   * @returns {AsyncGenerator<object, {ok: boolean, failure: object|undefined, visible: boolean}>}
   *   the chunks, then the outcome.
   */
  async function* attempt(options, route) {
    return yield* attemptWith(await optionsForRoute(options, route), route);
  }

  /**
   * Stream one route's answer with already-adapted options.
   *
   * @param {object} adapted - the adapted request options.
   * @param {object} route - the route being used, for logging.
   * @returns {AsyncGenerator<object, {ok: boolean, failure: object|undefined, visible: boolean}>}
   *   the chunks, then the outcome.
   */
  async function* attemptWith(adapted, route) {
    void route;
    let iterator;
    let visible = false;
    try {
      iterator = llm.stream(adapted)[Symbol.asyncIterator]();
      while (true) {
        const step = await iterator.next();
        if (step.done) break;
        const chunk = step.value;
        if (chunk?.type === 'finish') {
          const reason = chunk.reason;
          if (reason?.kind === 'error' || reason?.kind === 'aborted') {
            return { ok: false, failure: reason.failure, visible };
          }
          // The terminal frame is passed on: the consumer needs it.
          yield chunk;
          return { ok: true, failure: undefined, visible };
        }
        if (chunk?.type && chunk.type !== 'usage') visible = true;
        yield chunk;
      }
      // The stream ended without a terminal frame: treat it as a failure
      // rather than as a success, otherwise a silent adapter becomes an
      // "available" model forever.
      return { ok: false, failure: { code: 'STREAM_CLOSED', message: '模型流未给出终态帧' }, visible };
    } catch (error) {
      return {
        ok: false,
        failure: {
          code: typeof error?.code === 'string' ? error.code : 'UNKNOWN',
          message: typeof error?.message === 'string' ? error.message : String(error),
          status: typeof error?.status === 'number' ? error.status : undefined,
          providerRetryAfterMs:
            typeof error?.providerRetryAfterMs === 'number' ? error.providerRetryAfterMs : undefined,
        },
        visible,
      };
    } finally {
      try {
        await iterator?.return?.();
      } catch {
        // Closing a finished stream may throw; nothing to do about it.
      }
    }
  }

  /**
   * Run the chain with the re-entry marker in scope.
   *
   * The marker must be active while the chain body runs, not merely while the
   * generator is created. Two facts make the obvious spelling wrong:
   *
   *   - an async generator body executes on the first `next()`, not at
   *     creation, so `run(() => gen())` alone leaves the body unmarked;
   *   - `AsyncLocalStorage.run()` does not reach a generator body through
   *     `for await` either — the store is `undefined` inside the body.
   *
   * Wrapping the *iterator methods* is what puts the marker exactly where the
   * nested `llm.stream()` call happens, so our own sub-streams are recognised
   * and passed through instead of being wrapped again. Without it the plugin
   * wraps its own request forever and the process runs out of memory.
   *
   * @param {object} options - the original request options.
   * @returns {AsyncIterable<object>} the chunk stream.
   */
  function runChainInContext(options) {
    const iterator = reentry.run(true, () => runChain(options)[Symbol.asyncIterator]());
    const bound = {
      next: (...args) => reentry.run(true, () => iterator.next(...args)),
    };
    if (iterator.return !== undefined) {
      bound.return = (value) => reentry.run(true, () => iterator.return(value));
    }
    if (iterator.throw !== undefined) {
      bound.throw = (error) => reentry.run(true, () => iterator.throw(error));
    }
    return { [Symbol.asyncIterator]: () => bound };
  }

  /**
   * Run the chain, degrading to the original request on any plugin fault.
   *
   * The `try`/`catch` must wrap the *body* of the generator, not its
   * creation: an async generator body runs on the first `next()` call, which
   * happens in the consumer's context. A `catch` around the creation alone
   * would let a plugin fault escape into the agent loop and kill the turn.
   *
   * @param {object} options - the original request options.
   * @param {() => AsyncIterable<object>} next - the downstream chain.
   * @returns {AsyncIterable<object>} the chunk stream.
   */
  async function* safeChain(options, next) {
    let emitted = false;
    try {
      for await (const chunk of runChainInContext(options)) {
        emitted = true;
        yield chunk;
      }
    } catch (error) {
      // The plugin must never be the reason a turn dies.
      logger?.warn?.('model-round-robin: chain failed, passing through: %o', error);
      if (emitted) {
        // Content already reached the consumer: a second stream would
        // duplicate it. Close the request with a failure instead.
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code: 'PLUGIN_FAULT', message: 'model-round-robin 内部错误' } },
        };
        return;
      }
      yield* next();
    }
  }

  /**
   * The `llm/stream` listener.
   *
   * It owns the decision only when it can actually route: the plugin is on,
   * the priority list is non-empty, and the request is one it should handle.
   * Everything else returns `next()` untouched.
   */
  const disposeListener = ctx.on(
    'llm/stream',
    (options, next) => {
      try {
        // Our own sub-streams: the downstream chain handles them.
        if (reentry.getStore() === true) return next();
        if (!live.enabled) return next();
        if (options === null || typeof options !== 'object') return next();

        const routes = live.routes;
        if (routes.length === 0) return next();

        // A request without a session id is not an agent step — it is a
        // one-shot helper call (compaction, title generation, a tool probe).
        // Those keep their own model.
        if (typeof options.sessionId !== 'string' || options.sessionId === '') return next();

        // An auxiliary call declares a `purpose`. Those calls (compaction,
        // session titles, auto review) belong to their own feature and must
        // not be rerouted onto a different model.
        if (typeof options.purpose === 'string' && options.purpose !== '') return next();

        // A subagent session is routed only when the user asked for it.
        if (!live.includeSubagents && isSubagentSession(options.sessionId)) return next();

        return reentry.run(true, () => safeChain(options, next));
      } catch (error) {
        // The plugin must never be the reason a turn dies.
        logger?.warn?.('model-round-robin: llm/stream handler failed, passing through: %o', error);
        return next();
      }
    },
  );

  ctx.effect(() => () => {
    disposeListener();
  }, 'model-round-robin: llm/stream listener');

  // The browser half reaches the runtime through this Remote service.
  serviceBridge = { router, config: pluginConfig, llm, logger };
  ctx.effect(() => ctx.plugin(ModelRoundRobinService), 'model-round-robin: remote service');
  ctx.effect(() => () => {
    serviceBridge = null;
  }, 'model-round-robin: bridge cleanup');

  return { router, live };
}

export {
  DEFAULT_COOLDOWN_MS,
  ModelRouter,
  adaptOptions,
  clearCooldowns,
  emptyState,
  modelKey,
  normalizeRoutes,
  parseResetAt,
  parseRetryAfterMs,
  readState,
  resolveCooldownMs,
  statePath,
  writeState,
};
