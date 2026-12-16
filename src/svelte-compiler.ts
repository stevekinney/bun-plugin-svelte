import type { BuildConfig, PluginBuilder } from 'bun';

import { compileComponent } from './compile-component.js';
import { compileRuneModule } from './compile-module.js';
import { mapHookError } from './errors.js';
import {
  resolveCompileFilename,
  resolveCssMode,
  resolveDev,
  resolveHmr,
  resolveSide,
  validateOptions,
  type CompileKind,
  type DevServerHints,
  type GenerationSide,
  type SvelteOptions,
} from './options.js';
import {
  createVirtualCssRegistry,
  stripNamespacePrefix,
  VIRTUAL_CSS_NAMESPACE,
} from './virtual-css.js';

/**
 * What the compiler needs to know about where it runs: the `PluginBuilder`
 * handed to your `setup()`. Only `config` is read — `config.target` helps pick
 * the side, and a missing `config` marks the runtime `Bun.plugin()` loader,
 * which has no CSS loader (so `'external'` CSS degrades to `'none'`).
 */
export type CompilerHost = { config?: Partial<BuildConfig> | undefined };

/** One file to compile. `OnLoadArgs` from Bun satisfies this directly. */
export type CompileRequest = {
  /** Absolute path of the file. */
  path: string;
  /** Source text. Read from `path` when omitted. */
  source?: string;
} & DevServerHints;

/** Compiled JavaScript, ready to return from `onLoad`. */
export type CompiledOutput = {
  contents: string;
  loader: 'js';
};

/** A compiler configured with the same semantics as {@link import('./svelte-plugin.ts').sveltePlugin}. */
export type SvelteCompiler = {
  /** Compile a `.svelte` component. Applies `preprocess`, `css`, `compilerOptions`, and `transform`. */
  compileComponent: (request: CompileRequest) => Promise<CompiledOutput>;
  /** Compile a `.svelte.(js|ts)` rune module. Applies `preprocess`, `compilerOptions`, and `transform`. */
  compileModule: (request: CompileRequest) => Promise<CompiledOutput>;
  /**
   * Register the `onResolve`/`onLoad` pair that serves the virtual stylesheets
   * `'external'` CSS imports. Call it once on the same builder when your own
   * `onLoad` returns output from `compileComponent`; without it, components
   * with external CSS import a module nothing can load.
   */
  registerVirtualCss: (builder: Pick<PluginBuilder, 'onLoad' | 'onResolve'>) => void;
};

type HookContext = { path: string; filename: string; side: GenerationSide; kind: CompileKind };

async function runHook(
  hook: 'preprocess' | 'transform',
  path: string,
  input: string,
  call: () => string | undefined | Promise<string | undefined>,
): Promise<string> {
  try {
    return (await call()) ?? input;
  } catch (error) {
    throw mapHookError(error, hook, path);
  }
}

/**
 * Create a compiler that behaves exactly like the plugin: use it inside your
 * own `onLoad` when you need to wrap compilation (choose a CSS mode per file,
 * reject sources, rewrite output) with logic that does not fit the `css`,
 * `preprocess`, and `transform` options.
 *
 * Validates `options` and throws a `TypeError` for invalid ones.
 */
export function createSvelteCompiler(options: SvelteOptions, host: CompilerHost): SvelteCompiler {
  validateOptions(options);

  const target = host.config?.target;
  const hasCssLoader = host.config !== undefined;
  const dev = resolveDev(options);
  const cssRegistry = createVirtualCssRegistry();
  // `trimUnusedImports` drops plain imports only ever used as types
  // (`import { Shape } from './types'`), which TypeScript elides but the
  // transpiler would otherwise keep — and which then fail to resolve at
  // runtime because the module exports no such value. Side-effect imports
  // and imports used as values are kept.
  const transpiler = new Bun.Transpiler(
    target === undefined
      ? { loader: 'ts', trimUnusedImports: true }
      : { loader: 'ts', trimUnusedImports: true, target },
  );

  async function prepare(request: CompileRequest, kind: CompileKind) {
    const { path } = request;
    const side = resolveSide(options, request, target);
    const filename = resolveCompileFilename(options, path);
    const context: HookContext = { path, filename, side, kind };

    const original = request.source ?? (await Bun.file(path).text());
    const { preprocess } = options;
    const source =
      preprocess === undefined
        ? original
        : await runHook('preprocess', path, original, () => preprocess(original, context));

    const transformCode = (code: string): Promise<string> => {
      const { transform } = options;
      return transform === undefined
        ? Promise.resolve(code)
        : runHook('transform', path, code, () => transform(code, { ...context, dev }));
    };

    return { path, side, filename, context, source, transformCode };
  }

  return {
    async compileComponent(request) {
      const { path, side, filename, source, transformCode } = await prepare(request, 'component');

      let cssMode;
      try {
        cssMode = resolveCssMode(options, { path, filename, side }, hasCssLoader);
      } catch (error) {
        throw error instanceof TypeError ? error : mapHookError(error, 'css', path);
      }

      return compileComponent(source, path, {
        side,
        dev,
        hmr: resolveHmr(options, request, side, dev),
        cssMode,
        filename,
        compilerOptions: options.compilerOptions,
        warningFilter: options.warningFilter,
        cssRegistry,
        transformCode,
      });
    },

    async compileModule(request) {
      const { path, side, filename, source, transformCode } = await prepare(request, 'module');

      const compiled = await compileRuneModule(source, path, {
        side,
        dev,
        filename,
        warningFilter: options.warningFilter,
        compilerOptions: options.compilerOptions,
        transpiler,
      });

      return { contents: await transformCode(compiled.contents), loader: 'js' };
    },

    registerVirtualCss(builder) {
      // Strip the namespace prefix from the resolved path: Bun renders module
      // identity as `namespace:path`, so passing the prefixed specifier
      // through doubles the prefix in emitted CSS banners; the registry keys
      // by the bare identifier either way.
      builder.onResolve({ filter: /^bun-svelte:/ }, (args) => ({
        path: stripNamespacePrefix(args.path),
        namespace: VIRTUAL_CSS_NAMESPACE,
      }));

      builder.onLoad({ filter: /\.css$/, namespace: VIRTUAL_CSS_NAMESPACE }, (args) =>
        cssRegistry.load(args.path),
      );
    },
  };
}
