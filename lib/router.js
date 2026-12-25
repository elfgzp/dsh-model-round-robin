/**
 * Priority routing.
 *
 * The rule the user asked for, in one sentence: keep several models in a
 * priority list, always try the highest-priority one that is *not* cooling
 * down, and when a model fails, remember until when it is unavailable so the
 * next request goes straight to the next model instead of hitting the same
 * wall again.
 *
 * Everything in this module is a pure function or a plain class with no I/O,
 * so the behaviour can be exercised without a Host runtime. Persistence lives
 * in `lib/state.js`; the plugin entry point wires the two together.
 *
 * @module dsh-model-round-robin/router
 */

import { DEFAULT_COOLDOWN_MS, resolveCooldownMs } from './reset-time.js';
import { modelKey } from './state.js';

/**
 * One entry of the priority list.
 *
 * @typedef {object} RouteEntry
 * @property {string} provider - provider route id.
 * @property {string} model - model id.
 * @property {string} [reasoningEffort] - reasoning effort to request, when the
 *   target model is known to support it.
 */

/**
 * One model's cooldown record.
 *
 * @typedef {import('./state.js').CooldownEntry} CooldownEntry
 */

/**
 * The cooldown table.
 *
 * @typedef {Record<string, CooldownEntry>} CooldownTable
 */

/**
 * Normalize a priority list: drop malformed entries, remove duplicates while
 * keeping the first occurrence (so the earliest — highest priority — wins).
 *
 * @param {unknown} value - the raw configured list.
 * @returns {RouteEntry[]} a clean, ordered list.
 */
export function normalizeRoutes(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const routes = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue;
    const raw = /** @type {Record<string, unknown>} */ (entry);
    const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
    const model = typeof raw.model === 'string' ? raw.model.trim() : '';
    if (provider === '' || model === '') continue;
    const key = modelKey(provider, model);
    if (seen.has(key)) continue;
    seen.add(key);
    const effort = typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort.trim() : '';
    routes.push({
      provider,
      model,
      ...(effort === '' ? {} : { reasoningEffort: effort }),
    });
  }
  return routes;
}

/**
 * Whether a model is currently cooling down.
 *
 * A cooldown that has already expired is *not* cooling: the model became
 * available again on its own, and the next request naturally picks the
 * higher-priority model back up.
 *
 * @param {string} provider - provider route id.
 * @param {string} model - model id.
 * @param {CooldownTable} cooldowns - the cooldown table.
 * @param {number} [now] - current epoch ms.
 * @returns {boolean} whether the model is still in cooldown.
 */
export function isCoolingDown(provider, model, cooldowns, now = Date.now()) {
  const entry = cooldowns?.[modelKey(provider, model)];
  if (entry === undefined) return false;
  return entry.cooldownUntil > now;
}

/**
 * Plan which models to try for the next request.
 *
 * Priority is the physical order of the list. A model in cooldown is skipped
 * entirely — that is the whole point of the feature: do not hit a rate limit
 * again just because it sits at the top.
 *
 * The plan is a *list*, not a single model, because a model that fails during
 * this request must be followed by the next candidate. The list is computed
 * once, before the first attempt: the models that are cooling now stay out of
 * it, and the models that fail during the request are simply visited in
 * order.
 *
 * When *every* model is cooling down, only the one whose cooldown expires
 * first is tried. The rest keep counting down. Re-trying the whole chain would
 * multiply the requests against providers that just refused us.
 *
 * @param {RouteEntry[]} routes - the priority list.
 * @param {CooldownTable} cooldowns - the cooldown table.
 * @param {number} [now] - current epoch ms.
 * @returns {{attempts: RouteEntry[], cooling: RouteEntry[], allCooling: boolean}}
 *   the routes to try, the routes that are cooling down, and whether every
 *   model was cooling.
 */
export function planAttempts(routes, cooldowns, now = Date.now()) {
  const list = normalizeRoutes(routes);
  if (list.length === 0) return { attempts: [], cooling: [], allCooling: false };

  const cooling = list.filter((route) => isCoolingDown(route.provider, route.model, cooldowns, now));
  if (cooling.length === list.length) {
    // Everything is cooling down: try only the one that frees up first.
    const soonest = list
      .slice()
      .sort((a, b) => {
        const aUntil = cooldowns?.[modelKey(a.provider, a.model)]?.cooldownUntil ?? Infinity;
        const bUntil = cooldowns?.[modelKey(b.provider, b.model)]?.cooldownUntil ?? Infinity;
        return aUntil - bUntil;
      })[0];
    return { attempts: soonest === undefined ? [] : [soonest], cooling, allCooling: true };
  }

  return { attempts: list.filter((route) => !isCoolingDown(route.provider, route.model, cooldowns, now)), cooling, allCooling: false };
}

/**
 * Pick the single model to try for the next request.
 *
 * @param {RouteEntry[]} routes - the priority list.
 * @param {CooldownTable} cooldowns - the cooldown table.
 * @param {number} [now] - current epoch ms.
 * @returns {{route: RouteEntry|null, allCooling: boolean, skipped: RouteEntry[]}}
 *   the chosen route (or `null` when the list is empty), whether every model
 *   was cooling down, and the routes that are cooling down.
 */
export function selectRoute(routes, cooldowns, now = Date.now()) {
  const plan = planAttempts(routes, cooldowns, now);
  return {
    route: plan.attempts[0] ?? null,
    allCooling: plan.allCooling,
    skipped: plan.cooling,
  };
}

/**
 * Adapt one request for a different provider or model.
 *
 * Two fields must not survive a provider switch:
 *
 * - `maxTokens` was materialized for the *previous* route's context window.
 *   Carrying it to a route with a smaller cap produces a hard 400.
 * - `reasoningEffort` belongs to the previous model's reasoning profile. The
 *   host rejects an effort the target model does not declare, and it rejects
 *   it locally — the request never leaves the machine, and the user sees the
 *   model "silently skipped" for no visible reason.
 *
 * The incoming options object is deep-frozen by the agent loop, so a new
 * object is always built rather than the original being mutated.
 *
 * @param {object} options - the original request options.
 * @param {RouteEntry} route - the target route.
 * @param {object} [context] - adaptation context.
 * @param {Set<string>|null} [context.effortsOf] - the reasoning efforts the
 *   target model is known to support. `null` means "unknown", which leaves the
 *   declared effort in place; an empty set means "known to support none".
 * @returns {object} the adapted request options.
 */
export function adaptOptions(options, route, context = {}) {
  const next = { ...options, provider: route.provider, model: route.model };
  const sameRoute = options.provider === route.provider && options.model === route.model;

  // The reasoning effort belongs to the *route*, not to the request: the one
  // in `options` was materialized for the previous model, and a model that
  // does not declare that level is rejected by the host — locally, before the
  // request leaves the machine, so the model looks "silently skipped" for no
  // visible reason. A route that declares nothing gets the target model's own
  // default.
  const declared = typeof route.reasoningEffort === 'string' ? route.reasoningEffort.trim() : '';
  const efforts = context.effortsOf;

  if (declared === '') {
    // The route declares no level: the target model keeps its own default.
    // On the same route the caller's own effort is already valid, so it stays.
    if (!sameRoute) delete next.reasoningEffort;
  } else if (efforts instanceof Set) {
    // A known set — an empty set counts as known. Keep the effort only when
    // the target model actually declares it.
    if (efforts.has(declared)) next.reasoningEffort = declared;
    else delete next.reasoningEffort;
  } else {
    // "Not known" is not "unsupported": keep the route's declaration and let
    // the host decide. A capability rejection is handled separately and
    // never cools the model down.
    next.reasoningEffort = declared;
  }

  if (sameRoute) {
    // The request is already valid for this route: only the effort may be
    // adjusted above, and the output cap stays.
    return next;
  }

  delete next.maxTokens;
  return next;
}

/**
 * Failure codes that mean "this model does not accept this request shape",
 * not "this model is unavailable".
 *
 * A capability rejection must never put the model into cooldown: the model
 * is healthy, the request was wrong for it. The chain answers these by
 * retrying the same model without the offending option.
 */
export const CAPABILITY_FAILURE_CODES = new Set([
  'UNSUPPORTED_REASONING_EFFORT',
  'UNSUPPORTED_OPTION',
  'UNSUPPORTED_CONTENT',
  'INVALID_MODEL_REASONING',
  'INVALID_MODEL_MAX_TOKENS',
  'INVALID_REQUEST',
]);

/**
 * The priority router.
 *
 * It owns the cooldown table in memory and mirrors every change to the state
 * file through an injected writer, so the plugin can swap the persistence
 * layer for tests.
 */
export class ModelRouter {
  /**
   * @param {object} [options] - router options.
   * @param {RouteEntry[]} [options.routes] - the priority list.
   * @param {CooldownTable} [options.cooldowns] - an initial cooldown table.
   * @param {(state: object) => void} [options.persist] - called after every
   *   cooldown change with the whole state.
   * @param {number} [options.defaultCooldownMs] - fallback cooldown length.
   * @param {() => number} [options.now] - clock source.
   */
  constructor(options = {}) {
    /** @type {RouteEntry[]} */
    this.routes = normalizeRoutes(options.routes);
    /** @type {CooldownTable} */
    this.cooldowns = { ...(options.cooldowns ?? {}) };
    this.persist = typeof options.persist === 'function' ? options.persist : () => {};
    this.defaultCooldownMs =
      Number.isFinite(options.defaultCooldownMs) && options.defaultCooldownMs > 0
        ? Math.round(options.defaultCooldownMs)
        : DEFAULT_COOLDOWN_MS;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
  }

  /**
   * Replace the priority list.
   *
   * @param {unknown} routes - the new list.
   * @returns {RouteEntry[]} the normalized list that is now in force.
   */
  setRoutes(routes) {
    this.routes = normalizeRoutes(routes);
    return this.routes;
  }

  /**
   * Pick the model for the next request.
   *
   * @returns {{route: RouteEntry|null, allCooling: boolean, skipped: RouteEntry[]}}
   *   the selection.
   */
  select() {
    return selectRoute(this.routes, this.cooldowns, this.now());
  }

  /**
   * Plan the whole sequence of models for the next request.
   *
   * The plan is computed once, before the first attempt, so a model that is
   * cooling down is not tried even if an earlier model fails during this
   * request.
   *
   * @returns {{attempts: RouteEntry[], cooling: RouteEntry[], allCooling: boolean}}
   *   the plan.
   */
  plan() {
    return planAttempts(this.routes, this.cooldowns, this.now());
  }

  /**
   * Record a failure and put the model into cooldown.
   *
   * The cooldown length follows the approved order: the provider's own
   * numeric hint, then the recovery moment in the failure text, then the
   * default five hours. The failure reason and the consecutive failure count
   * are kept, so a model that comes back and fails again still carries its
   * history.
   *
   * @param {RouteEntry} route - the model that failed.
   * @param {object} failure - the `LlmFailure` shape.
   * @returns {CooldownEntry|null} the recorded entry, or `null` for a bad route.
   */
  recordFailure(route, failure) {
    if (route === null || typeof route !== 'object') return null;
    const provider = typeof route.provider === 'string' ? route.provider : '';
    const model = typeof route.model === 'string' ? route.model : '';
    if (provider === '' || model === '') return null;

    const now = this.now();
    const key = modelKey(provider, model);
    const previous = this.cooldowns[key];
    const cooldownMs = resolveCooldownMs(failure, this.defaultCooldownMs, now);
    const entry = {
      cooldownUntil: now + cooldownMs,
      failures: (previous?.failures ?? 0) + 1,
      code: typeof failure?.code === 'string' && failure.code !== '' ? failure.code : 'UNKNOWN',
      message: typeof failure?.message === 'string' ? failure.message : '',
      updatedAt: now,
    };
    this.cooldowns[key] = entry;
    this.flush();
    return entry;
  }

  /**
   * Record a success: the model is healthy, so its cooldown and its
   * consecutive failure count are cleared.
   *
   * @param {RouteEntry} route - the model that answered.
   * @returns {boolean} whether a cooldown was actually cleared.
   */
  recordSuccess(route) {
    if (route === null || typeof route !== 'object') return false;
    const key = modelKey(route.provider, route.model);
    if (this.cooldowns[key] === undefined) return false;
    delete this.cooldowns[key];
    this.flush();
    return true;
  }

  /**
   * Clear the cooldown of one model, or of every model.
   *
   * @param {string} [key] - the `provider/model` key; omit to clear all.
   * @returns {boolean} whether anything was cleared.
   */
  clear(key) {
    if (key === undefined) {
      if (Object.keys(this.cooldowns).length === 0) return false;
      this.cooldowns = {};
      this.flush();
      return true;
    }
    if (this.cooldowns[key] === undefined) return false;
    delete this.cooldowns[key];
    this.flush();
    return true;
  }

  /**
   * Drop the cooldowns whose expiry has passed.
   *
   * @returns {number} how many entries were dropped.
   */
  prune() {
    const now = this.now();
    let dropped = 0;
    for (const [key, entry] of Object.entries(this.cooldowns)) {
      if (entry.cooldownUntil <= now) {
        delete this.cooldowns[key];
        dropped += 1;
      }
    }
    if (dropped > 0) this.flush();
    return dropped;
  }

  /**
   * A snapshot of the current state, safe to send to the browser.
   *
   * @returns {object} the snapshot.
   */
  snapshot() {
    const now = this.now();
    return {
      routes: this.routes.map((route) => ({ ...route })),
      models: Object.entries(this.cooldowns).map(([key, entry]) => {
        const separator = key.indexOf('/');
        return {
          key,
          provider: separator === -1 ? '' : key.slice(0, separator),
          model: separator === -1 ? key : key.slice(separator + 1),
          cooldownUntil: entry.cooldownUntil,
          remainingMs: Math.max(0, entry.cooldownUntil - now),
          failures: entry.failures,
          code: entry.code,
          message: entry.message,
          cooling: entry.cooldownUntil > now,
        };
      }),
    };
  }

  /**
   * Write the current cooldown table out.
   */
  flush() {
    try {
      this.persist({ version: 1, models: { ...this.cooldowns } });
    } catch {
      // Persistence is best effort: a failed write must not break routing.
    }
  }
}
