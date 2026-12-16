import { assertBunRuntime } from './errors.js';
import { sveltePlugin } from './svelte-plugin.js';

assertBunRuntime(globalThis);

export { sveltePlugin } from './svelte-plugin.js';
export { createSvelteCompiler } from './svelte-compiler.js';
export { runeModuleFilter } from './options.js';
export type {
  CompilerHost,
  CompiledOutput,
  CompileRequest,
  SvelteCompiler,
} from './svelte-compiler.js';
export type {
  CompileKind,
  CssContext,
  CssMode,
  CssOption,
  DevServerHints,
  GenerationSide,
  PreprocessContext,
  PreprocessHook,
  SvelteCompilerOptions,
  SvelteOptions,
  TransformContext,
  TransformHook,
} from './options.js';
export type { VirtualCssLoadResult } from './virtual-css.js';

/**
 * Ready-to-use plugin instance with default options, so bunfig string
 * registration works directly:
 *
 * ```toml
 * [serve.static]
 * plugins = ["@lostgradient/bun-plugin-svelte"]
 * ```
 *
 * Bun resolves that string to this package's default export and expects an
 * already-constructed plugin object, not a factory. Call
 * {@link sveltePlugin} instead when you need options.
 */
export default sveltePlugin();
