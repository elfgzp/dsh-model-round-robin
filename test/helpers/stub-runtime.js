/**
 * Runtime shims for the two Host-side packages `index.js` imports.
 *
 * `index.js` imports `@deepseek-ai/dsh-typert-protocol` and
 * `@deepseek-ai/schemastery`. In a bare checkout those are not installed —
 * the Host resolves them from its own installation — so a unit test cannot
 * import `index.js` without a stand-in.
 *
 * The shims are deliberately minimal: they only have to be *shaped* like the
 * real packages for the code paths the unit tests exercise. The real
 * `schemastery` has no `.describe()` and no `.optional()`; the shim mirrors
 * that surface exactly (`.default()`, `.description()`, `.volatile()`), so a
 * mistake in `index.js` still shows up here.
 *
 * When the real packages *are* resolvable, they are used unchanged and no
 * shim is installed at all.
 *
 * Import this module **before** importing `index.js`.
 */

import * as nodeModule from 'node:module';

/** The two bare specifiers `index.js` needs. */
const TYPERT = '@deepseek-ai/dsh-typert-protocol';
const SCHEMASTERY = '@deepseek-ai/schemastery';

/**
 * Whether a bare specifier can be resolved from this file's location.
 *
 * @param {string} specifier - the bare package name.
 * @returns {boolean} whether the real package is available.
 */
function resolvable(specifier) {
  try {
    // Throws when the package is not installed.
    import.meta.resolve(specifier);
    return true;
  } catch {
    return false;
  }
}

/** A stand-in for `TypertRemoteService`. */
const TYPERT_SOURCE = `
export class TypertRemoteService {
  constructor(ctx, key, options) {
    this.ctx = ctx;
    this.key = key;
    this.options = options;
  }
}
`;

/**
 * A stand-in for `schemastery`.
 *
 * Only the builder surface `index.js` uses is reproduced. The chainable
 * methods return the same object, so the shape of `Config` is preserved.
 */
const SCHEMASTERY_SOURCE = `
function chain(kind) {
  const schema = {
    kind,
    meta: {},
    default(value) { schema.meta.default = value; return schema; },
    description(value) { schema.meta.description = value; return schema; },
    volatile() { schema.meta.volatile = true; return schema; },
  };
  return schema;
}
const s = {
  object: () => chain('object'),
  array: () => chain('array'),
  boolean: () => chain('boolean'),
  number: () => chain('number'),
  string: () => chain('string'),
};
export default s;
`;

/** Encode a module source as a `data:` URL. */
function dataUrl(source) {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

/**
 * Install the shims for the packages that are missing.
 *
 * @returns {string[]} the specifiers that were shimmed.
 */
export function installRuntimeShims() {
  const shimmed = [];

  const sources = new Map();
  if (!resolvable(TYPERT)) sources.set(TYPERT, TYPERT_SOURCE);
  if (!resolvable(SCHEMASTERY)) sources.set(SCHEMASTERY, SCHEMASTERY_SOURCE);
  if (sources.size === 0) return shimmed;

  const urls = new Map();
  for (const [specifier, source] of sources) {
    const url = dataUrl(source);
    urls.set(specifier, url);
    shimmed.push(specifier);
  }

  const resolve = (specifier, context, nextResolve) => {
    const url = urls.get(specifier);
    if (url !== undefined) return { url, shortCircuit: true, format: 'module' };
    return nextResolve(specifier, context);
  };

  // `registerHooks` runs the hooks in-thread and is the modern API. It is
  // not available on every Node release the plugin claims to support, so the
  // older out-of-thread loader is used as a fallback.
  if (typeof nodeModule.registerHooks === 'function') {
    const urlSources = new Map([...urls].map(([specifier, url]) => [url, sources.get(specifier)]));
    nodeModule.registerHooks({
      resolve,
      load(url, context, nextLoad) {
        const source = urlSources.get(url);
        if (source !== undefined) {
          return { format: 'module', shortCircuit: true, source };
        }
        return nextLoad(url, context);
      },
    });
    return shimmed;
  }

  const loaderSource = `
    const urls = ${JSON.stringify([...urls])};
    const sources = ${JSON.stringify([...sources])};
    export async function resolve(specifier, context, nextResolve) {
      const index = urls.indexOf(specifier);
      if (index !== -1) return { url: urls[index], shortCircuit: true };
      return nextResolve(specifier, context);
    }
    export async function load(url, context, nextLoad) {
      const index = urls.indexOf(url);
      if (index !== -1) return { format: 'module', shortCircuit: true, source: sources[index] };
      return nextLoad(url, context);
    }
  `;
  nodeModule.register(dataUrl(loaderSource), import.meta.url);
  return shimmed;
}
