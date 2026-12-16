import { compile, parse } from 'svelte/compiler';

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
  } = parameters;

  let result;
  try {
    result = compile(
      shouldScopeEveryElement(side, hmr, cssMode) ? withScopeSelector(source) : source,
      {
        ...compilerOptions,
        ...(warningFilter === undefined ? {} : { warningFilter }),
        filename,
        generate: side,
        css: cssMode === 'injected' ? 'injected' : 'external',
        dev,
        hmr,
      },
    );
  } catch (error) {
    throw mapCompileError(error, path);
  }

  forwardWarnings(result.warnings, path);

  let contents = transformCode === undefined ? result.js.code : await transformCode(result.js.code);
  const emitCss = cssMode === 'external' && side !== 'server';
  if (emitCss && result.css !== null && result.css.code !== '') {
    const specifier = cssRegistry.register(path, result.css.code);
    contents += `\nimport "${specifier}";`;
  }

  return { contents, loader: 'js' };
}

/**
 * Append an empty universal rule (` *{}`) to the end of the component's
 * `<style>` block, on the line of its closing tag so no line number moves.
 * The block is located with Svelte's parser rather than by searching for
 * `</style>`, which a script string could contain. A component with no style
 * block, or one the parser rejects (the compiler reports that properly), comes
 * back unchanged.
 */
export function withScopeSelector(source: string): string {
  let end: unknown;
  try {
    end = parse(source, { modern: true }).css?.content.end;
  } catch {
    return source;
  }

  return typeof end === 'number' ? `${source.slice(0, end)} *{}${source.slice(end)}` : source;
}
