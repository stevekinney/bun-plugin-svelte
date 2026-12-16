import type { BunPlugin, OnLoadArgs, PluginBuilder } from 'bun';

import { runeModuleFilter, validateOptions, type SvelteOptions } from './options.js';
import { createSvelteCompiler } from './svelte-compiler.js';

/**
 * Create a Bun plugin that compiles Svelte 5 `.svelte` components and
 * `.svelte.(js|ts)` rune modules (including names like `counter.svelte.test.ts`). Works with `Bun.build()`, the runtime
 * `Bun.plugin()`, and Bun's fullstack dev server (`[serve.static]` plugins in
 * `bunfig.toml`), including HMR when the dev server requests client code.
 *
 * To resolve libraries that ship raw component source behind a `svelte`
 * export condition, pass `conditions: ['svelte']` to `Bun.build()` yourself —
 * mutating `builder.config` from `setup()` is a no-op in every registration
 * mode (verified against Bun 1.3: `Bun.build` snapshots its config before
 * plugins run, the dev server hands plugins a config it never reads, and the
 * runtime builder has no config at all), so this plugin does not pretend to.
 */
export function sveltePlugin(options: SvelteOptions = {}): BunPlugin {
  validateOptions(options);

  return {
    name: '@lostgradient/bun-plugin-svelte',
    setup(builder: PluginBuilder) {
      // The runtime Bun.plugin() builder has no config; the compiler treats
      // that as "no CSS loader" and degrades external CSS to none.
      const compiler = createSvelteCompiler(options, builder);

      builder.onLoad({ filter: /\.svelte$/ }, (args: OnLoadArgs) =>
        compiler.compileComponent(args),
      );

      builder.onLoad({ filter: runeModuleFilter }, (args: OnLoadArgs) =>
        compiler.compileModule(args),
      );

      compiler.registerVirtualCss(builder);
    },
  };
}
