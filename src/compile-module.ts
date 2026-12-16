import { compileModule, type ModuleCompileOptions } from 'svelte/compiler';

import { blankTypeSyntax } from './blank-types.js';
import {
  forwardWarnings,
  isSvelteCompileError,
  mapCompileError,
  mapTranspileError,
  type SvelteWarning,
} from './errors.js';
import { moduleCompilerOptions, type GenerationSide, type SvelteOptions } from './options.js';

/** Everything a single `.svelte.(js|ts)` compilation needs, resolved ahead of time. */
export type RuneModuleCompileParameters = {
  side: GenerationSide;
  dev: boolean;
  /** Filename handed to the compiler — already rewritten by `compileFilename`. */
  filename: string;
  warningFilter: SvelteOptions['warningFilter'];
  /** The module-compatible subset of `compilerOptions` is forwarded to `compileModule`. */
  compilerOptions?: SvelteOptions['compilerOptions'];
  /** Shared TS transpiler; rune modules written in TypeScript are transpiled before `compileModule`. */
  transpiler: Bun.Transpiler;
};

/** JS module produced from a rune module, ready to return from `onLoad`. */
export type CompiledRuneModule = {
  contents: string;
  loader: 'js';
};

/**
 * Compile a `.svelte.js` / `.svelte.ts` rune module. `compileModule` only
 * accepts JavaScript, so TypeScript sources are transpiled first. HMR is never
 * passed here — a plain module has no component boundary to hot-swap.
 */
export async function compileRuneModule(
  source: string,
  path: string,
  parameters: RuneModuleCompileParameters,
): Promise<CompiledRuneModule> {
  const { side, dev, filename, warningFilter, compilerOptions, transpiler } = parameters;

  let javascriptSource = source;
  if (path.endsWith('.ts')) {
    try {
      javascriptSource = await transpiler.transform(source);
    } catch (error) {
      throw mapTranspileError(error, path);
    }
  }

  // The transpiler reprints the source, so diagnostics from compiling its
  // output carry transpiled positions. Keep that output as the module that
  // ships; only when a diagnostic needs reporting is the original source
  // compiled once more, with its type syntax blanked, to recover positions.
  const compileOptions: ModuleCompileOptions = {
    ...moduleCompilerOptions(compilerOptions),
    ...(warningFilter === undefined ? {} : { warningFilter }),
    filename,
    generate: side,
    dev,
  };
  const isTypeScript = path.endsWith('.ts');

  let result;
  try {
    result = compileModule(javascriptSource, compileOptions);
  } catch (error) {
    throw mapCompileError(
      isTypeScript ? pickRecoveredError(error, compileBlankedCopy(source, compileOptions)) : error,
      path,
    );
  }

  const warnings =
    isTypeScript && result.warnings.length > 0
      ? pickRecoveredWarnings(result.warnings, compileBlankedCopy(source, compileOptions))
      : result.warnings;
  forwardWarnings(warnings, path);

  return { contents: result.js.code, loader: 'js' };
}

/** Outcome of compiling the type-blanked copy of a source. */
export type BlankedOutcome =
  { kind: 'compiled'; warnings: readonly SvelteWarning[] } | { kind: 'failed'; error: unknown };

/**
 * Compile the type-blanked copy of `source` with the same options. Returns
 * `undefined` when the blanker declines. Never throws: recovery must not fail
 * a build that would otherwise succeed.
 */
function compileBlankedCopy(
  source: string,
  compileOptions: ModuleCompileOptions,
): BlankedOutcome | undefined {
  const blanked = blankTypeSyntax(source);
  if (blanked === undefined) return undefined;

  try {
    return { kind: 'compiled', warnings: compileModule(blanked, compileOptions).warnings };
  } catch (error) {
    return { kind: 'failed', error };
  }
}

/**
 * Choose the error to report: the blanked copy's error (same message, original
 * position) only when it is the same compiler error as the real one — the
 * same error code. In every other case keep the real error.
 */
export function pickRecoveredError(error: unknown, outcome: BlankedOutcome | undefined): unknown {
  if (
    outcome?.kind === 'failed' &&
    isSvelteCompileError(error) &&
    isSvelteCompileError(outcome.error) &&
    outcome.error.code === error.code
  ) {
    return outcome.error;
  }
  return error;
}

/**
 * Choose the warnings to report: the blanked copy's (original positions) only
 * when it produced the same warning codes in the same order. In every other
 * case keep the real warnings.
 */
export function pickRecoveredWarnings(
  warnings: readonly SvelteWarning[],
  outcome: BlankedOutcome | undefined,
): readonly SvelteWarning[] {
  if (
    outcome?.kind === 'compiled' &&
    outcome.warnings.length === warnings.length &&
    outcome.warnings.every((warning, index) => warning.code === warnings[index]!.code)
  ) {
    return outcome.warnings;
  }
  return warnings;
}
