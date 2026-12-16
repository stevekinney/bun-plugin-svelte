import type { BuildConfig } from 'bun';
import type { CompileOptions, Warning } from 'svelte/compiler';

import { isRecord, mapHookError } from './errors.js';

/**
 * Matches rune modules: `.svelte.` followed by any number of extra dotted
 * segments and then `js` or `ts`, so `counter.svelte.ts` and the test naming
 * Svelte's docs prescribe, `counter.svelte.test.ts`, are both compiled.
 * Mirrors `@sveltejs/vite-plugin-svelte`'s module filter. The single source
 * of truth for what counts as a rune module.
 */
export const runeModuleFilter = /\.svelte\.(?:[^.\\/]+\.)*(?:js|ts)$/;

/** Which code the Svelte compiler generates: DOM-mounting client code or SSR server code. */
export type GenerationSide = 'client' | 'server';

/**
 * How component `<style>` blocks are delivered: `'injected'` inlines them into
 * the JS bundle and appends them to the document at runtime (and into `head`
 * during SSR); `'external'` extracts them into a virtual CSS module that Bun
 * bundles as a real stylesheet; `'none'` compiles scoped classes but discards
 * the CSS entirely — for libraries that manage stylesheets out of band.
 */
export type CssMode = 'injected' | 'external' | 'none';

/** Which kind of source is being compiled: a `.svelte` component or a `.svelte.(js|ts)` rune module. */
export type CompileKind = 'component' | 'module';

/**
 * Compiler options the plugin owns. Each maps to the top-level plugin option
 * that controls it, so a misplaced key can be answered with a pointer to the
 * right place.
 */
const PLUGIN_OWNED_COMPILER_OPTIONS = {
  filename: 'compileFilename',
  generate: 'generate',
  css: 'css',
  dev: 'dev',
  hmr: 'hmr',
} as const;

/**
 * Svelte's `CompileOptions` minus the keys the plugin owns (`filename`,
 * `generate`, `css`, `dev`, `hmr` — set them through the top-level options).
 * Written with `Omit` over Svelte's own type, so fields added in newer Svelte
 * releases flow through without a plugin release.
 */
export type SvelteCompilerOptions = Omit<
  CompileOptions,
  keyof typeof PLUGIN_OWNED_COMPILER_OPTIONS
>;

/** What a per-file `css` function is told about the file being compiled. */
export type CssContext = {
  /** Absolute path of the source file. */
  path: string;
  /** The filename handed to the Svelte compiler, after `compileFilename`. */
  filename: string;
  /** The side being generated. */
  side: GenerationSide;
};

/** What a `preprocess` hook is told about the file being compiled. */
export type PreprocessContext = CssContext & { kind: CompileKind };

/** What a `transform` hook is told about the file being compiled. */
export type TransformContext = PreprocessContext & {
  /** The effective dev flag for this compile. */
  dev: boolean;
};

/**
 * Runs before compiling (and, for `.svelte.ts` modules, before TypeScript is
 * transpiled). Return a replacement source, or `undefined` to keep it. Throw
 * to fail the build for this file.
 */
export type PreprocessHook = (
  source: string,
  context: PreprocessContext,
) => string | undefined | Promise<string | undefined>;

/**
 * Runs on the compiled JavaScript. Return replacement code, or `undefined` to
 * keep it. For components in `'external'` CSS mode the plugin appends the
 * virtual stylesheet import _after_ this hook, so the hook never sees it and
 * cannot drop it.
 */
export type TransformHook = (
  code: string,
  context: TransformContext,
) => string | undefined | Promise<string | undefined>;

/** A CSS mode, or a function choosing one per file. */
export type CssOption = CssMode | ((context: CssContext) => CssMode);

/**
 * Extra fields Bun's fullstack dev server adds to `onLoad` arguments. They are
 * not part of the public `bun-types` surface, so every read goes through this
 * shape instead of trusting the type system.
 */
export type DevServerHints = {
  side?: GenerationSide;
  hmr?: boolean;
};

/** Options accepted by {@link import('./svelte-plugin.ts').sveltePlugin}. */
export type SvelteOptions = {
  /** Force client or server codegen. Overrides dev-server hints and build-target inference. */
  generate?: GenerationSide;
  /**
   * Enable dev-mode compiler checks and richer errors. Defaults to
   * `NODE_ENV === 'development'` — Bun only resolves Svelte's `development`
   * export condition under that exact value, so a looser default would make
   * the compiler and runtime disagree and crash SSR.
   */
  dev?: boolean;
  /**
   * CSS delivery mode, or a function choosing one per file. Defaults to
   * `'external'`. Under the runtime `Bun.plugin()` loader, an `'external'`
   * result — fixed or from the function — degrades to `'none'`.
   */
  css?: CssOption;
  /** Force HMR glue on or off. Defaults to the dev-server-supplied flag, else `dev` — and never applies to server compiles. */
  hmr?: boolean;
  /**
   * Rewrite the filename handed to the Svelte compiler. Scoped-CSS class
   * hashes derive from this filename, so workspace and published copies of the
   * same component must map to the same string here or server and client
   * output disagree on class names and cannot hydrate each other.
   */
  compileFilename?: (path: string) => string;
  /**
   * Filter compiler warnings before they are printed: return `false` to
   * suppress a warning. Forwarded to both component and rune-module compiles.
   */
  warningFilter?: (warning: Warning) => boolean;
  /**
   * Passed through to `svelte/compiler`: every `CompileOptions` field except
   * the ones the plugin owns (`filename`, `generate`, `css`, `dev`, `hmr`),
   * which are rejected with a `TypeError` naming the option to use instead.
   * Rune modules receive the subset `compileModule` understands: `rootDir`
   * and `experimental`.
   *
   * Set `rootDir` when builds run from different working directories:
   * Svelte hashes scoped-CSS class names from the filename relative to it,
   * and it defaults to `process.cwd()`.
   */
  compilerOptions?: SvelteCompilerOptions;
  /**
   * Compile components in a pool of worker threads once a build has enough of
   * them in flight to benefit. Defaults to `true`. Svelte's compiler is
   * synchronous, so on the main thread a build takes as long as the sum of its
   * compiles; a pool runs several at once. Compilation stays on the main
   * thread when this is `false`, when `compilerOptions` holds a function (a
   * function cannot be sent to a worker), and for builds too small to repay
   * starting workers. Rune modules always compile on the main thread.
   */
  workers?: boolean;
  /** Rewrite a file's source before it is compiled. See {@link PreprocessHook}. */
  preprocess?: PreprocessHook;
  /** Rewrite compiled JavaScript before it is returned. See {@link TransformHook}. */
  transform?: TransformHook;
};

function isGenerationSide(value: unknown): value is GenerationSide {
  return value === 'client' || value === 'server';
}

function isCssMode(value: unknown): value is CssMode {
  return value === 'injected' || value === 'external' || value === 'none';
}

function isCssOption(value: unknown): value is CssOption {
  return isCssMode(value) || typeof value === 'function';
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isFunction(value: unknown): value is (path: string) => string {
  return typeof value === 'function';
}

const OPTION_VALIDATORS = {
  generate: { isValid: isGenerationSide, expected: "'client' or 'server'" },
  css: {
    isValid: isCssOption,
    expected: "'injected', 'external', 'none', or a function returning one of them",
  },
  dev: { isValid: isBoolean, expected: 'a boolean' },
  hmr: { isValid: isBoolean, expected: 'a boolean' },
  compileFilename: { isValid: isFunction, expected: 'a function' },
  warningFilter: { isValid: isFunction, expected: 'a function' },
  workers: { isValid: isBoolean, expected: 'a boolean' },
  preprocess: { isValid: isFunction, expected: 'a function' },
  transform: { isValid: isFunction, expected: 'a function' },
} as const;

/**
 * Validate a plugin options object, throwing a `TypeError` describing the
 * first invalid field. Accepts anything structurally matching
 * {@link SvelteOptions}.
 */
export function validateOptions(options: unknown): asserts options is SvelteOptions {
  if (!isRecord(options)) {
    throw new TypeError(`sveltePlugin options must be an object, got ${typeof options}`);
  }

  for (const [field, { isValid, expected }] of Object.entries(OPTION_VALIDATORS)) {
    const value = options[field];
    if (value !== undefined && !isValid(value)) {
      throw new TypeError(`options.${field} must be ${expected}, got ${describeValue(value)}`);
    }
  }

  validateCompilerOptions(options['compilerOptions']);
}

/** Render a value for an error message; `JSON.stringify` alone yields `undefined` for functions. */
function describeValue(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function validateCompilerOptions(compilerOptions: unknown): void {
  if (compilerOptions === undefined) return;

  if (!isRecord(compilerOptions) || Array.isArray(compilerOptions)) {
    throw new TypeError(
      `options.compilerOptions must be an object, got ${Array.isArray(compilerOptions) ? 'array' : describeValue(compilerOptions)}`,
    );
  }

  for (const [key, option] of Object.entries(PLUGIN_OWNED_COMPILER_OPTIONS)) {
    if (key in compilerOptions) {
      throw new TypeError(
        `options.compilerOptions.${key} is managed by the plugin; use options.${option} instead`,
      );
    }
  }
}

/**
 * Resolve the effective dev flag: the explicit option wins, else `NODE_ENV`.
 *
 * Defaults to `NODE_ENV === 'development'` rather than `NODE_ENV !==
 * 'production'`. Bun only resolves Svelte's `esm-env` `development` export
 * condition when `NODE_ENV` is exactly `'development'`; any looser default
 * would compile components in dev mode while the runtime resolves its
 * production build, crashing SSR (`TypeError: undefined is not an object
 * (evaluating 'context.function[FILENAME]')`) whenever `NODE_ENV` is unset or
 * something else, such as `'test'`.
 */
export function resolveDev(options: SvelteOptions): boolean {
  return options.dev ?? process.env['NODE_ENV'] === 'development';
}

/**
 * Resolve which side to generate for a given load. Precedence: the explicit
 * `generate` option, then the dev server's per-request `side` hint, then
 * inference from the build target (`browser` bundles are client code; `node`
 * and `bun` bundles are server code), then `'server'` — the safe fallback for
 * the runtime `Bun.plugin()` builder, which exposes no build config at all.
 */
export function resolveSide(
  options: SvelteOptions,
  hints: DevServerHints,
  target: BuildConfig['target'] | undefined,
): GenerationSide {
  if (options.generate !== undefined) return options.generate;
  if (isGenerationSide(hints.side)) return hints.side;
  if (target === 'browser') return 'client';
  if (target === 'node' || target === 'bun') return 'server';

  return 'server';
}

/**
 * Resolve whether to compile with HMR glue. The explicit option wins, then the
 * dev server's hint, then the dev flag — but HMR is never enabled for server
 * compiles, where there is no live DOM to hot-swap.
 */
export function resolveHmr(
  options: SvelteOptions,
  hints: DevServerHints,
  side: GenerationSide,
  dev: boolean,
): boolean {
  if (side === 'server') return false;

  return options.hmr ?? hints.hmr ?? dev;
}

/**
 * Whether to make every element in a component carry its scoping class.
 *
 * Svelte puts the scoping class only on elements a selector can match, so
 * adding a selector for a previously unstyled element changes the component's
 * JavaScript even though the edit was CSS-only, and the dev server re-evaluates
 * the module (losing component state) instead of only swapping the stylesheet.
 * An empty universal rule makes every element match, so such an edit leaves the
 * JavaScript identical. It only pays off, and is only applied, where there is a
 * hot-reloaded client module and a separate stylesheet to swap.
 */
export function shouldScopeEveryElement(
  side: GenerationSide,
  hmr: boolean,
  cssMode: CssMode,
): boolean {
  return side === 'client' && hmr && cssMode === 'external';
}

/** Apply the `compileFilename` rewrite hook, defaulting to the path unchanged. */
export function resolveCompileFilename(options: SvelteOptions, path: string): string {
  return options.compileFilename === undefined ? path : options.compileFilename(path);
}

/**
 * Resolve the CSS mode for one file: the `css` option (calling it when it is a
 * function), validated, with `'external'` degraded to `'none'` when the host
 * has no CSS loader (the runtime `Bun.plugin()` builder). An invalid function
 * result throws an error naming the file.
 */
export function resolveCssMode(
  options: SvelteOptions,
  context: CssContext,
  hasCssLoader: boolean,
): CssMode {
  const option = options.css ?? 'external';
  let mode: unknown = option;
  if (typeof option === 'function') {
    try {
      mode = option(context);
    } catch (error) {
      // Any error the user's function throws (a TypeError included) is wrapped
      // so the build failure names the file; only the plugin's own validation
      // below throws a bare TypeError.
      throw mapHookError(error, 'css', context.path);
    }
  }

  if (!isCssMode(mode)) {
    throw new TypeError(
      `options.css returned ${describeValue(mode)} for ${context.path}; expected 'injected', 'external', or 'none'`,
    );
  }

  return mode === 'external' && !hasCssLoader ? 'none' : mode;
}

/**
 * The subset of `compilerOptions` that `compileModule` understands. Picked at
 * runtime rather than typed against `ModuleCompileOptions` so the package
 * still type-checks against Svelte versions that predate a given field.
 */
export function moduleCompilerOptions(
  compilerOptions: SvelteOptions['compilerOptions'],
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  if (compilerOptions === undefined) return picked;

  for (const key of ['rootDir', 'experimental'] as const) {
    if (compilerOptions[key] !== undefined) picked[key] = compilerOptions[key];
  }

  return picked;
}

/** Short, stable, filename-safe hash used to disambiguate virtual CSS specifiers. */
export function hashPath(value: string): string {
  return Bun.hash(value, 5381).toString(36);
}

/**
 * Compiles that must be waiting at once before any go to a worker. Bun calls
 * `onLoad` for every import of a module together, so the number waiting equals
 * the number of components in the build (measured: 5, 20, 50, 100 and 200
 * components peak at exactly that many). Starting workers costs about as much
 * as parallelism saves at 30 components (build time equal to in-process), is
 * 5% slower at 20, and pays off from 40 (3% faster) through 50 (13%), 100
 * (20%) and 200 (27%). Below it, in-process wins; so this sits just above the
 * break-even.
 */
export const WORKER_POOL_THRESHOLD = 32;

/**
 * More workers than this are slower: each loads its own copy of the compiler
 * and warms its own JIT. Measured at 200 components on 8 vCPUs, builds took
 * 1146 ms with 2 workers, 1123 ms with 3, 1149 ms with 4 and 1184 ms with 5;
 * at 50 components 505, 485, 518 and 531 ms.
 */
export const MAXIMUM_WORKERS = 3;

/**
 * Whether this configuration may use workers at all: not opted out, and
 * `compilerOptions` can be sent to a worker. A function inside it (`cssHash`,
 * or `runes` and `customElement` given as functions) is called by Svelte
 * during compilation and cannot be sent, so it forces in-process compilation.
 * `structuredClone` is the exact test the worker boundary applies. The
 * plugin-level functions (`compileFilename`, `warningFilter`, `css`,
 * `preprocess`, `transform`) run on the main thread around the compile and do
 * not matter here.
 */
export function canCompileInWorker(options: SvelteOptions): boolean {
  if (options.workers === false) return false;

  try {
    structuredClone(options.compilerOptions);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether one component should go to the worker pool: the configuration allows
 * it ({@link canCompileInWorker}) and at least `threshold` compiles (by
 * default {@link WORKER_POOL_THRESHOLD}) are waiting, this one included.
 */
export function shouldCompileInWorker(
  allowed: boolean,
  pendingCompiles: number,
  threshold: number = WORKER_POOL_THRESHOLD,
): boolean {
  return allowed && pendingCompiles >= threshold;
}

/**
 * Fewest workers worth starting. One worker adds no parallelism over the main
 * thread, yet still pays for loading the compiler, warming its JIT and passing
 * messages, so a pool smaller than this is slower than compiling in-process.
 */
export const MINIMUM_WORKERS = 2;

/**
 * Worker count for a machine with `parallelism` hardware threads: leave one for
 * the main thread, at most {@link MAXIMUM_WORKERS}. Returns 0 (no pool, compile
 * in-process) when fewer than {@link MINIMUM_WORKERS} would fit, which is any
 * machine with fewer than three hardware threads.
 */
export function resolvePoolSize(parallelism: number): number {
  const size = Math.min(parallelism - 1, MAXIMUM_WORKERS);
  return size < MINIMUM_WORKERS ? 0 : size;
}
