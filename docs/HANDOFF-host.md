# HANDOFF — Host half (card 2)

## Goal

Implement the Host side of the priority-ordered model router: the plugin
entry point (`index.js`), the cooldown state file (`lib/state.js`), the
recovery-time parser (`lib/reset-time.js`) and the priority router
(`lib/router.js`).

The behaviour, in one sentence: keep several models in a priority list, always
try the highest-priority model that is **not** cooling down, and when a model
fails, remember until when it is unavailable so the next request goes straight
to the next model instead of hitting the same wall again.

## Done

### Files

| File | Contents |
|---|---|
| `index.js` | `Config`, `apply`, the `llm/stream` middleware, the Typert Remote service, the degradation path |
| `lib/state.js` | Atomic cooldown persistence, tolerant reading, `modelKey` |
| `lib/reset-time.js` | Recovery-time parsing (`providerRetryAfterMs` → text → default) |
| `lib/router.js` | Priority planning, cooldown bookkeeping, cross-provider request adaptation |
| `docs/HANDOFF-host.md` | This file |
| `package.json` | **Added** `dependencies` + `peerDependencies` (Lead-approved; see Traps) |
| `cordis.patch.yml` | Row id aligned to the settings namespace (see Traps) |

### API facts established (all verified against the running DSH 0.3.0-rc.2)

- `llm/stream` is a waterfall: `(this: LlmRuntime, options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>`.
  A LOOP-built request is deep-frozen: **read it, never rewrite it**. A route
  change therefore builds a fresh `{...options, provider, model}` object.
- `StreamChunk`'s terminal frame is `{ type: 'finish', reason }`, with
  `reason: { kind: 'error', failure: LlmFailure }` on failure.
- `LlmFailure` = `{ message, code, status?, providerRetryAfterMs?, requestId?,
  offloadImages? }`.
- `GenerateOptions` carries `provider`, `model`, `reasoningEffort?`, `messages`,
  `maxTokens?`, `sessionId?`, `purpose?`, `signal?`.
- The **terminal** frame is the only place a failure is visible. A route
  therefore has to be *tried* before the chain can know it failed.
- `ctx.get('llm')` returns `undefined` when the service is absent (it does not
  throw), so it is the safe optional lookup.
- The Loader writes a new value into the **same** volatile reference
  (`updateVolatile` in `cordis-plugin-loader/src/config/entry.ts:198`), so the
  config is read live per request rather than snapshotted at startup.

### Config fields (all `.volatile()`, all read through `plain()`)

| Field | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | **`true`** | Master switch. On by default; an empty priority list still passes through. |
| `routes` | `{provider, model, reasoningEffort?}[]` | `[]` | The priority list; physical order is priority. |
| `defaultCooldownMs` | number | **`18000000`** (= 5 × 3600 × 1000) | Fallback cooldown when a failure carries no recovery time. |
| `includeSubagents` | boolean | **`true`** | Whether in-process subagents and Agent Teams children are routed too. |

### Routing rules implemented

1. The list is normalized on every read: malformed entries dropped, duplicates
   removed (first occurrence wins, so the highest priority survives).
2. **A model in cooldown is skipped** — never re-tried in the same request.
3. The plan is computed **once**, before the first attempt, so a model that
   starts cooling during this request does not join the plan.
4. **All models cooling** → only the one whose cooldown expires **first** is
   tried. The rest keep counting down. The whole chain is never re-run.
5. A failure puts the model into cooldown and keeps the failure reason and the
   consecutive failure count. A success clears both.
6. The cooldown expires on its own → the next request naturally picks the
   higher-priority model back up. Nothing polls.
7. **Cross-provider switch** strips `maxTokens` (materialized for the previous
   route's context window) and the `reasoningEffort` (belongs to the previous
   model's reasoning profile; the host rejects an unsupported effort *locally*,
   before the request leaves the machine).
8. A model that already produced visible content is **not** switched away from
   — the user would see two half-answers.
8. **A capability rejection is not an outage.** A model that rejects the
   request *shape* (an unsupported reasoning effort, for example) is healthy.
   Cooling it down would be wrong. The chain retries the same route once
   without the offending effort, and if that still fails the route is skipped
   **without** being cooled down.
9. **Auxiliary calls are never rerouted**: a request without `sessionId`, or
   with a `purpose` (compaction, session title, auto-review), is passed through
   untouched.
10. **`includeSubagents` is decided from the session header.** A subagent
    Session carries `origin: 'subagent'`; that is the marker the host itself
    uses to tell a child from an ordinary conversation
    (`dsh-agent/src/runtime-types.ts`, `dsh-subagent/src/child-agent.ts:140`).
    The `sessions` service is optional — when it is unavailable the session is
    treated as an ordinary one, because *not* routing a subagent is the safe
    side of the default.

### Recovery-time priority

`providerRetryAfterMs` → the recovery moment in the failure text → the default
five hours. The text is parsed in three shapes: ISO 8601 **with** a timezone,
a local wall-clock stamp (`2026/12/25 16:30`), and a relative delay
(`180s`, `5 minutes`, `30 分钟`) — the last one only when the text also says
what is being waited for (`hold|backoff|retry|resume|wait|恢复|重试|等待`),
so an incidental "timeout after 15s" is not mistaken for a recovery schedule.

The relative delay is matched by two patterns: an English one
(`ms|seconds|minutes|hours`, with a trailing `\b`) and a Chinese one
(`毫秒|秒钟|秒|分钟|小时|钟头`, without one). The English `\b` is an ASCII word
boundary, and a Chinese character is not a word character, so that boundary
never matches after `分钟` — a separate pattern is required rather than a
loosened one. The single-character units `分` and `时` are deliberately
absent, or `12月25日恢复` would be read as a number of days.

## RPC contract (for the browser half)

- **namespace**: `dsh-model-round-robin`
- **service key**: `ModelRoundRobinService`
- Host class: `class ModelRoundRobinService extends TypertRemoteService`,
  `super(ctx, 'ModelRoundRobinService', { namespace: 'dsh-model-round-robin' })`,
  mounted with `ctx.effect(() => ctx.plugin(ModelRoundRobinService), …)`.
- The prototype carries the Remote marker:
  `Object.defineProperty(proto, '@deepseek-ai/dsh-typert-protocol/remote-methods', { value: { version: 1, methods: [{ method, invocation: { kind: 'direct' } }] } })`.
- The service reaches the runtime through a module-level `serviceBridge`, because
  a Cordis service class is constructed with `(ctx)` only and never receives the
  plugin's `Config`.

### Methods

| method | params | returns |
|---|---|---|
| `snapshot` | **0** | `{ routes, models, defaults }` |
| `setRoutes` | **1** — `routes` | `{ ok: true, routes }` \| `{ ok: false, reason }` |
| `clearCooldown` | **1** — `key` | `{ ok: true, cleared }` \| `{ ok: false, reason }` |
| `modelEfforts` | **2** — `provider`, `model` | `{ ok, efforts, defaultEffort, supported }` |

> The parameter count must be identical in three places: the client
> descriptor, the Host method signature, and the client call site. The gateway
> validates the count and rejects the call otherwise. `clearCooldown` takes
> **one** argument always — pass `undefined` to clear every cooldown, never
> zero arguments.

```ts
type Route = { provider: string; model: string; reasoningEffort?: string }

type CooldownModel = {
  key: string            // "provider/model"
  provider: string
  model: string
  cooldownUntil: number  // epoch ms
  remainingMs: number    // epoch ms, 0 once expired
  failures: number       // consecutive failures
  code: string           // the last failure code, e.g. RATE_LIMIT
  message: string        // the last failure text
  cooling: boolean       // whether it is still cooling
}
```

`snapshot()` returns `{ routes, models, defaults: { defaultCooldownMs,
includeSubagents } }`.

### Configuration is written through the host settings service, not the RPC

- `ctx.remote.settings.describe()` → find `ns === 'dsh-model-round-robin'`
- `ctx.remote.settings.update('dsh-model-round-robin', patch, revision)`

The **settings namespace is the bundle patch row id**, not the package name.
Our `cordis.patch.yml` therefore declares `- id: dsh-model-round-robin`, which
makes the namespace and the package name coincide — but the id is what the
settings service reads (`dsh-settings/src/index.ts:329`,
`ns: entry.options.id`).

`setRoutes` remains available as an *immediate* path: the Host updates its
in-memory route list at once, without waiting for the settings write to come
back. The settings write remains the source of truth.

### Model catalog

The browser half reads the catalog from the host's own
`ctx.remote.models.catalog()` (moved from `remote.session.modelCatalog()` in
DSH 0.3.0). The provider list is `ctx.remote.llm.listProviders()`. The plugin
exposes no catalog RPC of its own. `modelEfforts(provider, model)` is the one
per-model query the plugin adds, because the host has no single-model
equivalent.

## Remaining

- Card 3 owns `client.js`, `locale/`, `icon.svg` — the browser half.
- Card 4 owns `test/*.test.js` — the unit tests.
- Card 5 owns the installation into the desktop profile and the live
  verification.

## Next step

1. Card 4: the unit tests can import `lib/reset-time.js` and `lib/router.js`
   directly — both are dependency-free and pure. `index.js` needs
   `@deepseek-ai/dsh-typert-protocol` and `@deepseek-ai/schemastery`, which the
   Host resolves from the installation (see Traps).
2. Card 5: install with `pnpm add`, register the bundle in
   `dsh.profile.bundles`, and put an **override row** (never a second
   `insert:`) into the profile's `cordis.patch.yml`:
   ```yaml
   - id: dsh-model-round-robin
     name: 'dsh-model-round-robin'
     config:
       enabled: false
   ```
   The override replaces the whole `config`, so every field it needs has to be
   written out.

## Traps

1. **`peerDependencies` are not optional — without them the plugin cannot even
   be imported.** The Loader's `ResolutionRouter` only routes a bare package
   name to the installation copy when the importing package declares that name
   in its `peerDependencies` (`dsh-app-boot/lib/index.js:2056`:
   `readPeerNames(directory).has(name)`). Without the declaration the import
   fails with `ERR_MODULE_NOT_FOUND` for `@deepseek-ai/dsh-typert-protocol`.
   Every shipped host plugin declares these peers; the values are the exact
   installation versions (`cordis` `~4.2.0`, `dsh-llm` and `dsh-typert-protocol`
   `0.3.0-rc.2`, `schemastery` `~3.20.0`).

2. **`schemastery` has no `.describe()`** — the method is `.description()`.
   `.optional()` does not exist either; use `.default('')` and treat the empty
   string as "not set". `.volatile()` is on the schema prototype and returns a
   new schema, so `.default(…).description(…).volatile()` is the working
   order.

3. **A volatile field is a reference, not a value.** `config.enabled === true`
   is always false; the value lives behind `.get()`. Every read goes through
   `plain()`. A field without `.volatile()` disappears from the settings page
   entirely (`volatileForm()` returns `undefined` and the row is dropped).

4. **The settings namespace is the patch row id.** `dsh-settings` derives it
   from `entry.options.id` (`dsh-settings/src/index.ts:329`), which is the
   `id:` written in `cordis.patch.yml` — *not* the package name and not the
   `name:` field. The installed plugins mostly differ here (`llm-minimax` vs
   `dsh-llm-minimax`, `autonomy-gate` vs `dsh-autonomy-gate`), which is why
   the two must be checked rather than assumed. Our id and our package name
   are deliberately identical so there is only one string to keep in sync.

5. **The failure is only visible in the terminal frame.** A route cannot be
   pre-judged as "failed" — it has to be tried. The chain therefore streams a
   route's chunks to the consumer *as they arrive* and decides from the
   terminal frame. Re-dispatching a successful route after probing it would
   issue the request twice; that bug was found and fixed during development.

6. **An async generator body runs on the first `next()`, not at creation.** A
   `try`/`catch` around the generator *creation* does not catch a fault in its
   body, and `AsyncLocalStorage.run()` does not reach the body either. Both the
   degradation wrapper and the re-entry marker therefore wrap the *iterator
   methods*, not the generator expression.

7. **The re-entry marker is what stops infinite recursion.** Every request the
   plugin dispatches goes through `llm/stream` again. Without the marker the
   plugin would wrap its own request forever — in the Host that means an
   unbounded recursion ending in an out-of-memory crash, not a visible error.
   The marker is an `AsyncLocalStorage` whose store is set while the chain
   runs.

   The first fix got the *mechanism* right but missed the *call site*: the
   marker wrapper was written and then never invoked, so the listener still
   entered the chain without it. The defect was invisible to a fake `llm`
   service that dispatches directly (no recursion), and only appeared against
   one that re-enters the waterfall the way the real runtime does. The chain
   now runs through `runChainInContext`, which wraps the iterator's `next`,
   `return` and `throw`; `safeChain` calls that, not `runChain` directly.

8. **The cooldown state is deliberately *not* in the settings document.**
   Writing it there pushes a settings revision on every failure, and the host
   recomputes the whole settings page (theme included) on every revision — a
   visible flash per failure. The state lives in its own JSON file under the
   DSH home and is written atomically (temp file in the same directory, then
   `rename`).

9. **The state file location** is `$DSH_HOME/model-round-robin-state.json`,
   where `$DSH_HOME` falls back to `~/.dsh`. The file is read tolerantly: a
   missing, empty, truncated or hand-mangled file yields an empty state instead
   of an exception.

10. **A capability rejection is not an outage.** A model that rejects the
    request *shape* (an unsupported reasoning effort, for example) is healthy.
    Cooling it down would be wrong; the model is not unavailable. The chain
    retries the same route once without the offending effort, and if that still
    fails the route is skipped **without** being cooled down.

11. **`adaptOptions` applies the route's effort even on the same route.** The
    early return for "same provider and model" used to skip the effort
    entirely, so a route that declared `reasoningEffort: 'high'` silently sent
    no effort at all. The output cap (`maxTokens`) is still only stripped on a
    provider change.

12. **The `llm/stream` listener registration** (the whole block, with its
    degradation path):

```js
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
```

    The `catch` above covers the *setup*; the chain body has its own wrapper
    (`safeChain`), because an async generator body runs on the first `next()`
    and a fault there would otherwise escape into the agent loop.

## Decisions

- **The plugin follows its own priority list, not the model selector.** The
  user picks several models once and sets their order; the router then uses
  that list regardless of which model the selector currently shows. This is
  what the user asked for ("手动选择好几个，然后设置优先级").
- **The plan is computed once per request.** Recomputing it between attempts
  would let a model that just failed re-enter the plan on the next attempt.
- **`defaultCooldownMs` is five hours** (18 000 000 ms) — the user's stated
  default ("如果错误信息没有恢复时间则默认取 5 小时后重试").
- **A relative delay in the failure text is only trusted with recovery
  wording.** Otherwise an ordinary timeout message would invent a countdown.
- **`clearCooldown` accepts one argument, always.** A "clear everything" call
  passes `undefined`, because the gateway validates the argument count.
- **The state file is written on every cooldown change.** It is small, and the
  write is atomic, so a crash can never leave a half-written file.
