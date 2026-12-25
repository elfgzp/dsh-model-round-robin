# HANDOFF — repo & plugin skeleton (card 1)

## Goal

Create the public GitHub repository `elfgzp/dsh-model-round-robin` and lay down the
plugin skeleton: `package.json`, `cordis.patch.yml`, `README.md`, `LICENSE`,
`.gitignore`, plus the `lib/` `locale/` `test/` `docs/` directory skeleton.

Repository path: `~/Github/dsh-model-round-robin`, default branch `main`.

## Done

- Read `dsh-plugin-dev` §第 1 步 / §第 1C 步 / §第 1D 步.
- Read `dsh-doc/references/host-plugin.md` (manifest + Config conventions) and
  `dsh-doc/references/dsh-version.md` (the `engines.dsh` prerelease rule).
- Confirmed the running DSH version is `0.3.0-rc.2` via
  `cordis_inspect` → `Runtime.getVersion`.
- Initialised the git repo with `git init -b main` and set the **repo-level**
  identity only (`user.email me@elfgzp.cn`, `user.name Elf`). The global git
  identity is still empty and was not touched.
- Wrote the five base files and the four empty directories (`.gitkeep`).
- Created the GitHub repo, made the first commit, and pushed to `main`.

### Manifest facts gathered from installed packages

`dsh.client` needs `platform: "web"` and an `inject` list of the client
packages whose slots we use. From packages already installed in the desktop
profile:

- `settings.section` is registered as
  `ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id, order, label, locale }, Component))`
  — `label` is the translated section title, and `t` is only available inside the
  occupant, so the title is read through the locale service directly.
  Reference: `dsh-branch-worktree/client.js:1032`.
- `conversation.input.model.options` / `conversation.input.model.pane` are the
  official slots for adding rows to the model menu. Reference:
  `dsh-llm-tencent-intranet/lib/client.js:1423,1473`.
- The `dsh-llm-tencent-intranet` manifest injects
  `@deepseek-ai/dsh-client-ui-model-selection` for model-slot work; that
  package was not observed in the desktop profile, so the current
  `package.json` injects only `dsh-client-locale`, `dsh-client-ui-settings`
  and `dsh-client-ui-conversation`. **Card 3 must confirm the exact inject list
  against the packages present in the target profile** and widen it if the
  model-selection slot needs more.

## Remaining

- Card 2: Host-side core (`lib/state.js`, `lib/reset-time.js`, `lib/router.js`,
  `index.js`).
- Card 3: `client.js`, `locale/*.json`, `icon.svg`, `docs/` details.
- Card 4: `test/*.test.js`.
- Card 5: install into the desktop profile and verify behaviour.

## Next step

Card 2 can start as soon as card 1 is closed. It owns `index.js` and `lib/*.js`.
Two API facts it needs, already confirmed by the lead:

- `llm/stream` is a waterfall event with signature
  `(this: LlmRuntime, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>`.
- `LlmFailure` carries `message` / `code` / `status` / `providerRetryAfterMs`.

## Traps

1. **`git` is broken in this shell unless the injected config env is cleared.**
   The session exports `GIT_CONFIG_COUNT=10` with `GIT_CONFIG_KEY_*` pointing at
   a codex credential helper, so *every* git command that reads config fails
   with `error: missing config key GIT_CONFIG_KEY_0`. This hits `git init`,
   `git config`, `git commit`, `git status`, `git grep` — everything.
   **Workaround: prefix every git command with `env -u GIT_CONFIG_COUNT`.**
   (Setting `GIT_CONFIG_COUNT=0` does *not* work — git still expects key 0.)
2. `GIT_CONFIG_VALUE_*` / `GIT_CONFIG_KEY_*` are also present, but the count
   variable is the one that must be unset.
3. Do not commit `pnpm-lock.yaml` — it is in `.gitignore` on purpose.
4. The package must ship `locale/*.json` and an icon, and `package.json` must
   export `./locale/*.json` and `./icon`; the Plugin Manager reads the title and
   description from the locale JSON **without activating the plugin**. A
   missing `meta.title` / `meta.description` falls back to the package name and
   description.
5. `engines.dsh` alone decides compatibility. `0.3.0-rc.2` is a prerelease, so
   a range like `^0.3.0` would reject it — `>=0.3.0-rc.2` is used instead.
6. The plugin ships its own `cordis.patch.yml`, so the **profile** must use an
   override row (`- id:`) and never a second `insert:` for the same id —
   a duplicate id makes both rows disappear from the settings page while
   `--dump-config` still exits 0.
7. `settings.section` and the config fields must use `.volatile()` for reading
   and `plain()` for values, otherwise the settings row silently disappears or
   the plugin silently no-ops.
8. The pre-push secret scan has a pattern made of two letters plus a hyphen
   that also matches the tail of a word ending in "task" followed by a hyphen.
   Keep every tracked document free of hyphenated labels in that shape, and
   free of the real home path.

## Decisions

- **Company-external plugin (GitHub + `ghc`)** — the plugin is a generic model
  routing utility with no internal network, no internal data formats and no
  company business logic, so publishing it publicly leaks nothing. This follows
  the §第 0 步 two-way decision of `dsh-plugin-dev`.
- **Repository-level identity only.** `git config user.email/name` was set
  inside the repository, never with `--global`.
- **`engines.dsh: ">=0.3.0-rc.2"`** — lower bound is the running version copied
  exactly with its prerelease suffix, per `dsh-version.md`.
- **`dsh.client.inject` kept minimal** (`dsh-client-locale`,
  `dsh-client-ui-settings`, `dsh-client-ui-conversation`) rather than copied
  from another plugin, because the three needed slots are covered by exactly
  these packages. Card 3 verifies and widens if necessary.
- **Plugin defaults to off.** The README states this; Card 2 owns the actual
  `Config` default.
- **First commit contains only the skeleton.** `index.js`, `client.js` and the
  `lib/*.js` contents belong to Cards 2 and 3 and were intentionally left out
  of the initial commit, so that a single commit maps to a single card.
