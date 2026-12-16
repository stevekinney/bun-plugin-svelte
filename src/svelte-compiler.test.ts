import { describe, expect, it } from 'bun:test';
import type { BunPlugin, OnLoadArgs, PluginBuilder } from 'bun';

import { buildHost, fixture } from '../test/compiler-helpers.js';
import { createSvelteCompiler, sveltePlugin, type SvelteOptions } from './index.js';
import { runeModuleFilter } from './options.js';

describe('createSvelteCompiler', () => {
  it('validates options', () => {
    expect(() => createSvelteCompiler({ generate: 'sideways' } as any, buildHost)).toThrow(
      TypeError,
    );
  });

  it('infers the side from the build target', async () => {
    const result = await createSvelteCompiler(
      { dev: false },
      { config: { target: 'bun' } },
    ).compileComponent({
      path: fixture('plain.svelte'),
    });

    expect(result.contents).toContain('svelte/internal/server');
  });

  it('honors dev-server hints on the request', async () => {
    const result = await createSvelteCompiler({ dev: true }, buildHost).compileComponent({
      path: fixture('plain.svelte'),
      side: 'client',
      hmr: true,
    });

    expect(result.contents).toContain('import.meta.hot');
  });
});

/** The plugin's behavior, rebuilt by hand on the public exports. */
function handWrittenPlugin(options: SvelteOptions): BunPlugin {
  return {
    name: 'hand-written',
    setup(builder: PluginBuilder) {
      const svelte = createSvelteCompiler(options, builder);

      builder.onLoad({ filter: /\.svelte$/ }, (args: OnLoadArgs) => svelte.compileComponent(args));
      builder.onLoad({ filter: runeModuleFilter }, (args: OnLoadArgs) =>
        svelte.compileModule(args),
      );
      svelte.registerVirtualCss(builder);
    },
  };
}

describe('a hand-written onLoad built on the exports', () => {
  async function bundle(plugin: BunPlugin, entrypoint: string) {
    const result = await Bun.build({
      entrypoints: [entrypoint],
      target: 'browser',
      external: ['svelte', 'svelte/*'],
      plugins: [plugin],
      throw: false,
    });

    expect(result.success).toBe(true);
    const outputs: Record<string, string> = {};
    for (const output of result.outputs) {
      outputs[output.path.replace(/.*\./, '.')] = await output.text();
    }
    return outputs;
  }

  it.each(['composite.svelte', 'counter.svelte', 'counter-state.svelte.ts'])(
    'produces the same bundle as the plugin for %s, external CSS included',
    async (name) => {
      const options: SvelteOptions = { generate: 'client', dev: false };

      const fromPlugin = await bundle(sveltePlugin(options), fixture(name));
      const fromHandWritten = await bundle(handWrittenPlugin(options), fixture(name));

      expect(fromHandWritten).toEqual(fromPlugin);
      if (name.endsWith('.svelte')) expect(fromHandWritten['.css']).toContain('{');
    },
  );
});
