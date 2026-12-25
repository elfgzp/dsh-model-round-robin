# HANDOFF — client UI (card 3)

## Goal

Deliver the browser half of `dsh-model-round-robin`: a settings page and a
model-menu entry that let the user pick several models, order them by
priority, and see which models are cooling down after a quota or rate-limit
failure.

Scope of this card: `client.js`, `locale/en.json`, `locale/zh.json`,
`icon.svg`, and this document. The Host core (`index.js`, `lib/`) belongs to
card 2 and was not touched.

## Done

### Files written

| File | Content |
|---|---|
| `client.js` | 1526 lines; the whole browser half (three slots, the model picker, the bilingual dictionaries, the theme-only stylesheet). |
| `locale/en.json` | `meta` block plus the 56 English copy strings. |
| `locale/zh.json` | `meta` block plus the same 56 keys in Chinese. |
| `icon.svg` | Original 64×64 icon: three route nodes joined by a returning arrow. |

### Slot registrations (all three live in `registerSlots`, client.js:1423)

1. **`settings.section`** — client.js:1439.
   `id: 'dsh-model-round-robin'`, `order: 60`, `label: () => bind()('slotLabel')`,
   `locale: NS`. The label is a thunk so the locale service re-reads it on
   every projection; `bind()` is `ctx.locale.bind('model-round-robin')`.
   The occupant receives `slotProps.t` and renders `SettingsPage` (client.js:900).
   The owner prop `close` is not used: this page is reachable from the
   left-bottom Settings entry and never needs to leave the page itself.

2. **`conversation.input.model.options`** — client.js:1455.
   `id: 'model-round-robin'`, `order: 10`, `locale: NS`. The occupant is a
   `button` with `role="menuitem"` and `data-model-menu-pane="model-round-robin"`,
   which matches the pane key so the menu can return focus to the invoking row.
   It uses the owner props `locked` (the row is disabled while the composer
   refuses changes) and `openPane({ key, title })`.

3. **`conversation.input.model.pane`** — client.js:1467.
   `key: 'model-round-robin'` — the key domain is open, and `agent-team` already
   owns `agent-team`, so this plugin uses its own key. The occupant is
   `ModelMenuPane` (client.js:1322); it uses the owner props `dismiss` (closes
   the menu and focuses its trigger before another overlay opens) and
   `reportFailure` (the menu owner's toast). The pane places its own initial
   focus with `autoFocus` on its "Open full settings" button.

   The pane's jump to the settings page reads the optional `pluginNavigation`
   service with `ctx.get('pluginNavigation')` and prefers `openBundle(package)`,
   falling back to `openItem(id)`. The service is absent in some compositions,
   so the lookup is soft and a failure is reported through `reportFailure`.

### RPC contract this half expects

Namespace `dsh-model-round-robin`, service key `ModelRoundRobinService`,
every method `invocation: { kind: 'direct' }` and `result: { mode: 'src-json' }`.
The descriptors live in `TYPERT_REMOTE` (client.js:253).

| Method | Parameters | Client call site | Return |
|---|---|---|---|
| `snapshot` | 0 | client.js: `callRemote(face, 'snapshot', [])` | `{ routes: Route[], models: CooldownModel[], defaults: { defaultCooldownMs: number, includeSubagents: boolean } }` |
| `setRoutes` | 1 (`routes`) | `callRemote(face, 'setRoutes', [routes])` | `{ ok: true, routes }` or `{ ok: false, reason, message? }` |
| `clearCooldown` | 1 (`key`) | `callRemote(face, 'clearCooldown', [key])` | `{ ok: true, cleared }` or `{ ok: false, reason, message? }` |
| `modelEfforts` | 2 (`provider`, `model`) | `callRemote(face, 'modelEfforts', [provider, model])` | `{ ok: true, efforts, defaultEffort, supported }` or the failure shape |

Types, as agreed with the Host half:

```
Route         = { provider: string, model: string, reasoningEffort?: string }
CooldownModel = { key: string /* "provider/model" */, provider: string, model: string,
                  cooldownUntil: number, remainingMs: number, failures: number,
                  code: string, message: string, cooling: boolean }
```

**Argument-count trap, handled.** The gateway validates the number of
arguments against the declaration, so the descriptor length, the Host
signature and the call site must agree. Every call site passes exactly the
declared count. `clearCooldown` always receives **one** argument: the key for
one model, or `undefined` to clear every cooldown (client.js:1074 clears all,
client.js:1088 clears one). Passing zero arguments there is rejected by the
gateway.

### Where the configuration lives

The enable switch, the default cooldown, the subagent switch and the priority
list are **settings**, not Remote state:

- Read: `ctx.remote.settings.describe()` → `{ ok, value }` envelope; the
  namespace is found by `value.namespaces[].ns === 'dsh-model-round-robin'`.
- Write: `ctx.remote.settings.update('dsh-model-round-robin', patch, revision)`.

The settings namespace is the **package name** `dsh-model-round-robin`, not the
bundle patch row id. `setRoutes(routes)` is the immediate-apply bypass next to
the settings write: the settings document stays the source of truth, and
`setRoutes` only makes the new order take effect at once (client.js:986
`writeRoutes`).

Cooldown state is **not** in settings. It is read through `snapshot()` and
changed through `clearCooldown(key)` only.

The model catalog comes from the Host's own `ctx.remote.models.catalog()`,
read softly through `ctx.get('remote.models')` — never listed in an inject
list, because an older host without that namespace would drop the whole
plugin. `modelEfforts(provider, model)` is the per-model reasoning-level
lookup.

### Settings-page behaviour

- Enable switch, default off; the default cooldown is 5 hours; the subagent
  switch is on.
- The priority list is the physical order, top to bottom: P1 first.
- Each row shows the priority, the model name, the provider, and a health
  badge: ready, or cooling with the remaining time and the failure reason in
  the row's tooltip. A cooling row also gets a per-row "clear this cooldown"
  button.
- "+ Add models" opens a provider-grouped checkbox dialog; several models can
  be ticked at once and are appended in one batch, and a model already in the
  list is shown as added and cannot be ticked twice.
- Rows reorder by dragging the handle, and by the ↑ / ↓ buttons.
- "Clear all cooldowns" calls `clearCooldown(undefined)`.

### Theme and packaging rules

Only `--dsw-alias-*` theme tokens are used; no Harness client package is
imported as a module. Every control — the switch, the checkboxes, the icon
buttons, the select — is hand-written, so no `dsh-client-ui-*` package can
change under this plugin and blank a slot. The stylesheet is installed once
into `document.head` under the id `dsh-model-round-robin-style`.

Copy goes through `ctx.locale.register('model-round-robin', 'en'|'zh', dict)`
and the `t` prop the slot framework injects.

### `dsh.client.inject` conclusion

The manifest currently injects `@deepseek-ai/dsh-client-locale`,
`@deepseek-ai/dsh-client-ui-settings` and `@deepseek-ai/dsh-client-ui-conversation`.

**This is sufficient as it stands, and adding
`@deepseek-ai/dsh-client-ui-model-selection` is not required.** Reasons:

- The manifest list only *orders activation* of packages whose slots this
  plugin contributes into. The three slots used here
  (`settings.section`, `conversation.input.model.options`,
  `conversation.input.model.pane`) are already declared by the shipped
  `ui-settings` / `ui-conversation` packages that the manifest injects.
- `ui-model-selection` declares the `conversation.input.model` seat and its
  three child slots. This plugin never registers into `conversation.input.model`
  itself, and it never imports anything from `ui-model-selection`; the model
  menu reaches it through the child slots it does register into. Adding the
  package would only add an activation-order edge this plugin does not use.
- The runtime `inject` of the client half is `['slots', 'locale']`. `remote` is
  deliberately *not* a hard dependency: the plugin still activates on a host
  that does not publish it, and the settings page then shows its
  "host not ready" banner instead of disappearing.

If the Lead prefers belt-and-braces activation ordering, adding
`@deepseek-ai/dsh-client-ui-model-selection` to `dsh.client.inject` is safe
but is a change to `package.json`, which belongs to another card.

## Remaining

- **Card 2 (Host core)** must publish the `dsh-model-round-robin` Remote with
  the four methods above and own the settings namespace
  `dsh-model-round-robin` with the fields `enabled` (boolean),
  `defaultCooldownMs` (number), `includeSubagents` (boolean) and `routes`
  (array of `{ provider, model }`).
- **Card 5** must install the plugin and verify the settings page, the model
  menu row and the detail pane in a real browser. This half has only been
  syntax-checked; it has not been rendered.
- `modelEfforts` is wired through the bridge but no control uses it yet. The
  per-model reasoning-level dropdown was not part of the approved design, so
  the call site exists without a caller.

## Next step

1. Card 2 confirms the Host method signatures match the table above exactly
   (parameter count and order), then the plugin can be installed.
2. Card 5 installs it into the desktop profile and opens
   **Settings → Model round-robin** to check: the enable switch, adding models
   from the provider-grouped dialog, reordering by drag and by ↑/↓, the
   cooldown badge and its countdown, and "Clear all cooldowns".
3. Then open the model picker in a conversation: the root menu must show
   "Round-robin settings" below the model and reasoning rows, and it must open
   the detail pane with the priority list and the "Open full settings" button.
4. Switch the interface language and confirm the settings navigation label and
   every string follow (the dictionaries are registered for `en` and `zh`).

## Traps

1. **The `parameters` length must match the call site.** This is the one
   failure that makes every Remote call fail at once with
   `expected 1 argument(s), got 0`. `clearCooldown` is the dangerous one,
   because "clear everything" tempts a zero-argument call; it must stay at
   exactly one argument, with `undefined` meaning "all".
2. **`clearCooldown(undefined)` is one argument, not zero.** The bridge always
   spreads `args`, so the count is stable.
3. **`remote.models` must never appear in an inject list.** A host without
   that namespace would refuse to activate the plugin at all. It is read with
   `ctx.get('remote.models')` and the lookup is wrapped in a try/catch.
4. **`remote` itself is soft.** The client half injects only `['slots',
   'locale']` and reaches `remote` through `ctx.inject(['remote'], ...)`,
   which simply never runs on a host that lacks it.
5. **The settings namespace is the package name**, `dsh-model-round-robin`.
   The bundle patch row id is a different thing; writing to the wrong one
   silently persists nothing.
6. **`settings.describe()` returns a `{ ok, value }` envelope** and
   `settings.update()` returns one too. Both must be unwrapped, and a refused
   update must be shown as a failure rather than swallowed — a silent failure
   looks exactly like "the switch does nothing".
7. **A stale revision rejects the write.** The bridge reads the revision
   first and passes it to `update`.
8. **Do not import a `dsh-client-ui-*` package as a module.** Those packages
   change without notice and a throwing component blanks the slot entry.
   Everything in this half is hand-written for that reason.
9. **The `settings.section` label must be a thunk.** A plain string would be
   frozen in the language that was active at registration time.
10. **The locale files carry a `strings` object besides `meta`.** The shipped
    convention is `meta` only, and the Plugin Manager reads `meta` alone; the
    extra `strings` block is the bilingual copy record this card was asked to
    ship. The in-code dictionaries and the JSON files are generated from the
    same tables, so the two key sets cannot drift.

## Decisions

- **The settings page is the primary surface.** It lives in
  `settings.section` with `order: 60`, which puts it after the shipped
  entries and before the late ones, next to the other feature pages.
- **The model-menu entry is a summary plus a jump**, not a second editor. The
  root row shows how many models are configured; the detail pane shows the
  priority list, the cooldown state and a button that opens the full settings
  page. Editing the order in a 240px pane would be cramped, and two editors
  for one list would be a source of conflicts.
- **The priority list is the physical order.** There is no separate "pinned"
  concept: P1 is simply the first row, which is what the user asked for.
- **The route order is written to settings first, then applied through
  `setRoutes`.** The settings document is the durable source of truth; the
  Remote call only makes the change effective immediately. Writing in the
  other order would let the two disagree.
- **The cooldown badge counts down in the browser.** The page re-reads the
  snapshot on a timer so the remaining time stays true; the Host remains the
  authority on when a cooldown actually ends.
- **A per-row cooldown clear was added next to the global one.** Clearing one
  bad entry is the common case when a quota turns out to be restored early.
- **The jump from the pane uses `pluginNavigation`.** It is read softly
  because the service only exists in some compositions; when it is missing,
  the pane reports the failure through the menu's own toast rather than
  failing silently.
- **The plugin defaults to off**, matching the approved design: the settings
  switch starts at `false`, so installing the plugin changes nothing until the
  user turns it on.
