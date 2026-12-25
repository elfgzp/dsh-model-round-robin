/**
 * Recovery-time parsing.
 *
 * Where a "when does this model come back" answer comes from, in priority order:
 *
 *   1. `LlmFailure.providerRetryAfterMs` — the provider's own numeric hint.
 *   2. The failure text, which upstream providers write in three shapes:
 *      - ISO 8601 with a timezone (`2026-12-25T16:30:00Z`, `+08:00`),
 *      - a local wall-clock stamp (`2026/12/25 16:30`, `2026-12-25 16:30:00`),
 *      - a relative delay (`180s`, `~180 seconds`, `5 minutes`), which is only
 *        trusted when the text also says what is being waited for.
 *   3. Nothing usable → the caller's default (5 hours).
 *
 * Every function here is pure and clock-injectable, so the behaviour is
 * testable without touching the wall clock.
 *
 * @module dsh-model-round-robin/reset-time
 */

/** Default cooldown when a failure carries no usable recovery hint: five hours. */
export const DEFAULT_COOLDOWN_MS = 5 * 60 * 60 * 1000;

/**
 * Wording that marks a relative delay as a *wait for recovery* rather than an
 * incidental duration ("the upstream timed out after 15s").
 *
 * Both English and Chinese forms are accepted because the upstream message
 * language follows the provider, not the user.
 */
const RECOVERY_WORDING =
  /hold|backoff|retry|resume|wait|cool\s*down|恢复|重试|等待|限流|冷却/i;

/**
 * ISO 8601 with an explicit timezone. A naive timestamp is deliberately not
 * matched here: without a timezone its meaning depends on the machine that
 * read it, so it is handled by the local-time rule below instead.
 */
const ISO_WITH_ZONE =
  /\b(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\b/;

/**
 * A local wall-clock stamp. `2026/12/25 16:30` is what one Chinese gateway
 * writes; the dash-separated form is accepted too.
 */
const LOCAL_STAMP =
  /(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/;

/** A relative delay written in seconds, minutes or hours. */
const RELATIVE_DELAY =
  /(\d{1,6})\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b/i;

/**
 * A relative delay written with Chinese units.
 *
 * The English pattern cannot serve this: its trailing `\b` is an ASCII word
 * boundary, and a Chinese character is not a word character, so the boundary
 * between `分钟` and the following text never matches. The units are listed
 * longest first (`秒钟` before `秒`, `分钟` before a bare `秒`) so the longer
 * unit always wins.
 *
 * The single-character units `分` and `时` are deliberately absent: `12月25日恢复`
 * and `3时` would be read as a number of minutes or hours, turning a date into
 * a duration.
 */
const CHINESE_DELAY = /(\d{1,6})\s*(毫秒|秒钟|秒|分钟|小时|钟头)/;

/** Unit multipliers, in milliseconds. */
const UNIT_MS = {
  ms: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60 * 1000,
  min: 60 * 1000,
  mins: 60 * 1000,
  minute: 60 * 1000,
  minutes: 60 * 1000,
  h: 60 * 60 * 1000,
  hr: 60 * 60 * 1000,
  hrs: 60 * 60 * 1000,
  hour: 60 * 60 * 1000,
  hours: 60 * 60 * 1000,
  毫秒: 1,
  秒钟: 1000,
  秒: 1000,
  分钟: 60 * 1000,
  小时: 60 * 60 * 1000,
  钟头: 60 * 60 * 1000,
};

/**
 * Parse a provider's numeric retry hint.
 *
 * A hint that is zero, negative, non-finite, or absurdly large is rejected:
 * a bogus hint must not park a model for years, and it must not park it for
 * zero milliseconds either (that would turn a rate limit into a hot loop).
 *
 * @param {unknown} value - the raw `providerRetryAfterMs` field.
 * @param {number} [now] - current epoch ms, for reference.
 * @returns {number} delay in milliseconds, or `0` when unusable.
 */
export function parseRetryAfterMs(value, now = Date.now()) {
  void now;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  // Ten days is already beyond any sane provider hint; beyond that the value
  // is noise rather than a schedule.
  if (value > 10 * 24 * 60 * 60 * 1000) return 0;
  return Math.round(value);
}

/**
 * Parse the recovery moment out of a failure message.
 *
 * @param {unknown} message - the provider or transport failure text.
 * @param {number} [now] - current epoch ms; relative delays are measured from here.
 * @returns {number} epoch ms of the recovery moment, or `0` when nothing usable
 *   was found. Never guesses: `0` means "fall back to the default cooldown".
 */
export function parseResetAt(message, now = Date.now()) {
  const text = typeof message === 'string' ? message : '';
  if (text === '') return 0;

  const iso = ISO_WITH_ZONE.exec(text);
  if (iso) {
    const ms = Date.parse(iso[1].replace(' ', 'T'));
    if (Number.isFinite(ms) && ms > 0) return ms;
  }

  const local = LOCAL_STAMP.exec(text);
  if (local) {
    const ms = new Date(
      Number(local[1]),
      Number(local[2]) - 1,
      Number(local[3]),
      Number(local[4]),
      Number(local[5]),
      local[6] === undefined ? 0 : Number(local[6]),
    ).getTime();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }

  // A relative delay only counts when the text also explains what is waited
  // for. "timeout after 15s" is an elapsed duration, not a recovery schedule,
  // and treating it as one invents a countdown the provider never promised.
  if (RECOVERY_WORDING.test(text)) {
    const rel = RELATIVE_DELAY.exec(text) ?? CHINESE_DELAY.exec(text);
    if (rel) {
      const amount = Number(rel[1]);
      const unit = rel[2].toLowerCase();
      const factor = UNIT_MS[unit] ?? UNIT_MS[unit.replace(/s$/, '')];
      if (Number.isFinite(amount) && amount > 0 && factor !== undefined) {
        const ms = now + amount * factor;
        if (Number.isFinite(ms)) return ms;
      }
    }
  }

  return 0;
}

/**
 * Resolve the cooldown a failure should cause.
 *
 * The order is fixed by the approved design: the provider's own numeric hint
 * wins, then the text, then the default.
 *
 * @param {object} failure - the `LlmFailure` shape.
 * @param {number} [defaultCooldownMs] - fallback cooldown.
 * @param {number} [now] - current epoch ms.
 * @returns {number} cooldown length in milliseconds.
 */
export function resolveCooldownMs(failure, defaultCooldownMs = DEFAULT_COOLDOWN_MS, now = Date.now()) {
  const retryAfter = parseRetryAfterMs(failure?.providerRetryAfterMs, now);
  if (retryAfter > 0) return retryAfter;

  const resetAt = parseResetAt(failure?.message, now);
  if (resetAt > 0) {
    const delta = resetAt - now;
    // A recovery moment in the past means "already recovered"; fall back to the
    // default rather than treating it as a zero-length cooldown.
    if (delta > 0) return delta;
  }

  return defaultCooldownMs;
}
