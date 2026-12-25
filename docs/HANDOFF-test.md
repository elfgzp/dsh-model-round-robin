# HANDOFF — unit tests and verification scripts (card 4)

## Goal

Write the unit tests for the priority-ordered model router, covering the
approved behaviour end to end: recovery-time parsing, priority routing with
cooldown skipping, cooldown bookkeeping, atomic persistence across a restart,
cross-provider request adaptation, and the plugin's own failure handling.

The tests use nothing but Node's built-in `node:test` and `node:assert/strict`.
No dependency was added, no install was run, and no file outside `test/` and
this document was touched.

## Done

### Test files

| File | Cases | Covers |
|---|---|---|
| `test/reset-time.test.js` | 23 | `lib/reset-time.js` — recovery-time parsing and the cooldown resolution order |
| `test/router.test.js` | 41 | `lib/router.js` — priority routing, cooldown bookkeeping, request adaptation |
| `test/state.test.js` | 25 | `lib/state.js` — atomic persistence, tolerant reading, clearing |
| `test/index.test.js` | 30 | `index.js` — the `llm/stream` middleware and its degradation paths |
| `test/helpers/stub-runtime.js` | — | Runtime shim for the two Host packages `index.js` imports |
| `test/helpers/fake-context.js` | — | A fake Cordis context whose waterfall matches the real one |

Total: **119 cases, all passing**.

### How the tests run

```bash
node --test test/*.test.js
```

Nothing else is needed: no install step, no network, no running Host.

### The seven approved behaviours, and where each is pinned

1. **Recovery-time priority** — `providerRetryAfterMs` beats the failure text,
   which beats the five-hour default.
   `reset-time.test.js`: "parseRetryAfterMs accepts…", "resolveCooldownMs
   prefers the provider hint over the text", "resolveCooldownMs falls back to
   the text…", "resolveCooldownMs falls back to the default…".
2. **The first model that is not cooling is chosen, in physical order.**
   `router.test.js`: "selectRoute picks the highest priority model…",
   "selectRoute skips a cooling model and picks the next one",
   "planAttempts lists every model that is not cooling, in priority order";
   `index.test.js`: "a routed request uses the first model of the priority
   list", "a failing model is followed by the next one in the priority list".
3. **A cooling model is skipped; only the earliest-expiring one is tried when
   everything is cooling.**
   `router.test.js`: "isCoolingDown is true while the cooldown has not
   expired", "selectRoute tries only the earliest-expiring model when all are
   cooling"; `index.test.js`: "a model in cooldown is skipped entirely",
   "when every model is cooling only the earliest expiring one is tried".
4. **An expired cooldown returns the higher-priority model; a success clears
   the cooldown and the failure count; a repeated failure keeps the history.**
   `router.test.js`: "ModelRouter returns to the higher priority model once
   the cooldown expired", "ModelRouter keeps the failure count and reason when
   a model fails again", "ModelRouter clears the cooldown and the failure
   count on a success"; `index.test.js`: "the failure of a model is recorded
   with its reason and count".
5. **A provider switch strips `maxTokens` and an unsuitable
   `reasoningEffort`; the frozen request object is never mutated.**
   `router.test.js`: "adaptOptions returns a new object and never mutates the
   frozen input", "adaptOptions strips maxTokens on a provider switch",
   "adaptOptions drops the declared effort the target model does not support";
   `index.test.js`: "the plugin never mutates the request options it is given".
6. **The cooldown state is written atomically to its own file and survives a
   restart; a damaged file is tolerated.**
   `state.test.js`: "writeState leaves no temp file behind", "writeState
   creates the missing directories", "the cooldown state survives a restart",
   "readState tolerates a corrupted file", "readState tolerates an empty
   file"; `index.test.js`: "the cooldown state is written to the state file",
   "the cooldown survives a restart".
7. **The plugin degrades to a pass-through and is on by default** (an empty priority list still passes through).
   `index.test.js`: "a disabled plugin passes the request through untouched",
   "a plugin fault is degraded into a pass-through", "an empty priority list
   passes the request through untouched", "a request without a session id is
   never rerouted", "an auxiliary request with a purpose is never rerouted".

Beyond the seven, the suite also pins: the recovery-time parsing in all three
textual shapes, the Chinese relative-duration units, the capability-rejection
path (retried without the effort, never cooled down), the aborted-request
path, the subagent switch, and the re-entry guard.

## Remaining

- Card 5 owns the installation into the desktop profile and the live check.
- The browser half (`client.js`, `locale/`, `icon.svg`) has no unit tests
  here; it is Card 3's code and is verified through the installed plugin.

## Next step

Card 5 can start as soon as this card is closed. Before shipping, run the
suite once more from a clean checkout:

```bash
node --test test/*.test.js
```

Expect `tests 119 / pass 119 / fail 0`.

## Traps

1. **`index.js` needs two Host packages that are not installed in a bare
   checkout.** It imports `@deepseek-ai/dsh-typert-protocol` and
   `@deepseek-ai/schemastery`; the Host resolves them from its own
   installation, so a unit test cannot import `index.js` without a stand-in.
   `test/helpers/stub-runtime.js` installs one — but only for the packages
   that are genuinely missing, so the real ones are used unchanged wherever
   they are available.
2. **The shim must be imported before `index.js`.** The hooks are installed
   at import time, and the import of `index.js` has to happen after them.
3. **A fake `llm` that does not route its own calls back through the
   waterfall hides the re-entry bug entirely.** The real runtime dispatches
   through `ctx.waterfall(...)`, so a request the plugin issues travels
   through the plugin's own `llm/stream` listener again. The fake in
   `test/helpers/fake-context.js` reproduces that; without it the whole
   recursion class of bug is invisible.
4. **A runaway recursion must fail, not exhaust the heap.** The fake `llm`
   takes a `maxCalls` budget, so a broken re-entry guard turns into a normal
   assertion failure instead of `FATAL ERROR: heap out of memory` taking the
   whole test run with it.
5. **`withTempHome` must be awaited.** It restores `DSH_HOME` in a `finally`.
   A non-awaited wrapper restores it before the test body starts, and the
   plugin then writes its cooldown state into the **real** DSH home. This
   actually happened during development — the stray file was found and
   removed — so the guard test "the tests never write a cooldown state into
   the real DSH home" now pins it.
6. **Every state test uses its own temp directory.** `fs.mkdtempSync` under
   the OS temp directory, never the real DSH home.
7. **The relative-duration parser needs the recovery wording.** "timeout after
   15s" is an elapsed duration and must stay unparsed; only text that says
   what is being waited for counts. The Chinese units deliberately exclude
   the single characters "分", "时", "天" and "日", so "12月25日恢复" is not
   read as a duration.
8. **`node --test` without arguments also picks up `test/helpers/`.** The
   helpers contain no `test()` calls, so nothing is reported, but the
   documented command is `node --test test/*.test.js` regardless.
9. **Every git command in this repository needs the injected config
   environment cleared**, otherwise it fails with "missing config key
   GIT_CONFIG_KEY_0". Prefix it with
   `env -u GIT_CONFIG_COUNT -u GIT_CONFIG_KEY_0 -u GIT_CONFIG_VALUE_0`.

## Decisions

- **The tests describe the approved behaviour, not the current
  implementation.** Two cases were written against the requirement and were
  initially red: the Chinese relative-duration units and the re-entry guard.
  Both were implementation defects; the implementation was fixed and the
  tests were kept as they are.
- **The re-entry regression test asserts a bound, not an exact count.**
  `listenerCalls <= 3` and `llm.calls.length <= 2` pin "the plugin's own
  request does not start the chain again" without freezing an incidental
  detail of the waterfall.
- **The fake context copies the real Cordis waterfall semantics** (listeners
  outermost-first, `next()` vetoes the rest) rather than simplifying them,
  because the simplified version hid the recursion defect.
- **No mocking framework.** `node:test`'s `mock.module` is not available in
  this Node release, so the two Host packages are stubbed with
  `node:module`'s own hook API instead.
