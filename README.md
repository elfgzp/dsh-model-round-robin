# dsh-model-round-robin

Priority-ordered model fallback for DeepSeek Harness (DSH).

Instead of pinning one model and hoping it stays available, choose several models
and give them a priority order. When the highest-priority model is cooling down
(quota exhausted, rate limited), the router automatically falls through to the
next one — and automatically returns to the higher-priority model once it
recovers.

## Why

Picking a single model means a quota error ends your turn. Switching models by
hand every time a provider rate-limits you is tedious and easy to get wrong.
This plugin keeps a priority list and does the switching for you:

- The highest-priority available model is always used.
- A model that fails with a quota/rate-limit error is put into a **cooldown**
  and skipped until it recovers.
- Recovery time is read from the provider when it is reported
  (`providerRetryAfterMs`), otherwise parsed from the error text (ISO timestamp,
  local date/time, or relative duration). When no recovery time can be
  determined, the model is retried after the default cooldown of **5 hours**.
- When every model in the list is cooling down, the one whose cooldown expires
  soonest is tried first.
- A successful call clears the cooldown for that model.

Cooldown state is persisted to disk, so it survives a DSH restart — a provider
that is still rate-limiting you is not retried on every restart.

## Install

Install into a DSH profile with the plugin manager, or add the bundle to your
profile:

```bash
# in your profile directory
pnpm add github:elfgzp/dsh-model-round-robin
```

Then register it in the profile's `package.json` under `dsh.profile.bundles`:

```json
{
  "dsh": {
    "profile": {
      "bundles": ["dsh-model-round-robin"]
    }
  }
}
```

and restart DSH.

## Usage

Open **Settings → Model round robin** (the entry at the bottom of the left
settings rail) to:

- pick the models you want in the chain, grouped by provider;
- order them by priority (drag, or use the up/down buttons) — the first entry
  is the one that gets used whenever it is available;
- see each model's current cooldown state and remaining time;
- set the default cooldown used when the provider reports no recovery time;
- enable or disable the behaviour for sub-agents;
- clear all cooldown state manually.

The model selector in the composer also carries an entry that opens the same
configuration, so you do not have to leave the conversation to reorder the
chain.

## Known limitations

- Only provider errors that DSH surfaces as an `LlmFailure` can trigger a
  cooldown; a plain network timeout is not treated as a quota problem.
- Cross-provider fallback drops provider-specific options that the target
  provider does not understand (for example a reasoning-effort setting).
- The plugin is **on by default**, but does nothing until you pick models: with
  an empty priority list every request passes through untouched. Open the
  installing; until then the router does nothing and every request goes to the
  model chosen in the composer.

## License

MIT — see [LICENSE](LICENSE).
