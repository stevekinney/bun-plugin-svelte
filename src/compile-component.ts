import type { Warning } from 'svelte/compiler';

import {
  deserializeError,
  restoreWarning,
  runComponentCompile,
  type ComponentCompileJob,
  type ComponentCompileOutcome,
} from './compile-core.js';
import { forwardWarnings, mapCompileError } from './errors.js';
import {
  shouldScopeEveryElement,
  type CssMode,
  type GenerationSide,
  type SvelteOptions,
} from './options.js';
import type { VirtualCssRegistry } from './virtual-css.js';

/** Everything a single `.svelte` compilation needs, resolved ahead of time. */
export type ComponentCompileParameters = {
  side: GenerationSide;
  dev: boolean;
  hmr: boolean;
  cssMode: CssMode;
  /** Filename handed to the compiler — already rewritten by `compileFilename`. */
  filename: string;
  compilerOptions: SvelteOptions['compilerOptions'];
  warningFilter: SvelteOptions['warningFilter'];
  cssRegistry: VirtualCssRegistry;
  /**
   * Rewrites the compiled JavaScript. Runs before the external-CSS import is
   * appended, so a rewrite can never drop the import.
   */
  transformCode?: ((code: string) => string | Promise<string>) | undefined;
  /**
   * Runs the Svelte compiler for one job. Defaults to this thread; the plugin
   * passes a worker-backed runner when a build has enough components to
   * benefit. Either way the outcome is plain data, so everything after it
   * behaves identically.
   */
  runCompile?:
    | ((job: ComponentCompileJob) => ComponentCompileOutcome | Promise<ComponentCompileOutcome>)
    | undefined;
};

/** JS module produced from a component, ready to return from `onLoad`. */
export type CompiledComponent = {
  contents: string;
  loader: 'js';
};

/**
 * Compile a `.svelte` component for one side, applying `transformCode` to the
 * compiled JavaScript. In `'external'` CSS mode, client
 * compiles register their extracted CSS as a virtual module and import it;
 * server compiles never emit a CSS import (SSR output has nowhere to load a
 * stylesheet). `'injected'` mode needs no plugin-side CSS handling because the
 * compiled JS delivers its own styles (into the document at runtime, into
 * `head` during SSR). `'none'` compiles scoped classes but discards the CSS —
 * for libraries whose stylesheets are built out of band.
 */
export async function compileComponent(
  source: string,
  path: string,
  parameters: ComponentCompileParameters,
): Promise<CompiledComponent> {
  const {
    side,
    dev,
    hmr,
    cssMode,
    filename,
    compilerOptions,
    warningFilter,
    cssRegistry,
    transformCode,
    runCompile = runComponentCompile,
  } = parameters;

  const outcome = await runCompile({
    source,
    side,
    dev,
    hmr,
    scopeEveryElement: shouldScopeEveryElement(side, hmr, cssMode),
    css: cssMode === 'injected' ? 'injected' : 'external',
    filename,
    compilerOptions:
      warningFilter === undefined ? compilerOptions : withoutWarningFilter(compilerOptions),
  });
  if (!outcome.ok) throw mapCompileError(deserializeError(outcome.error), path);

  forwardWarnings(filterWarnings(outcome.warnings, warningFilter, path), path);

  let contents = transformCode === undefined ? outcome.code : await transformCode(outcome.code);
  const emitCss = cssMode === 'external' && side !== 'server';
  if (emitCss && outcome.css !== null && outcome.css !== '') {
    const specifier = cssRegistry.register(path, outcome.css);
    contents += `\nimport "${specifier}";`;
  }

  return { contents, loader: 'js' };
}

/**
 * `warningFilter` is a function, which cannot cross into a worker, so it runs
 * here over the compiler's warnings: the same warnings in the same order that
 * Svelte would have filtered itself. A throw maps like any other compile failure.
 */
function filterWarnings(
  warnings: Warning[],
  warningFilter: SvelteOptions['warningFilter'],
  path: string,
): Warning[] {
  try {
    const restored = warnings.map(restoreWarning);
    return warningFilter === undefined ? restored : restored.filter(warningFilter);
  } catch (error) {
    throw mapCompileError(error, path);
  }
}

/** The top-level `warningFilter` replaces one given inside `compilerOptions`, as it always has. */
function withoutWarningFilter(compilerOptions: SvelteOptions['compilerOptions']) {
  if (compilerOptions === undefined) return undefined;
  const { warningFilter: _replaced, ...rest } = compilerOptions;
  return rest;
}
