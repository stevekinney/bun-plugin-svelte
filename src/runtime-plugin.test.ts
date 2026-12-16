import { describe, expect, it } from 'bun:test';
import { plugin } from 'bun';

import type { CssContext } from './options.js';
import { sveltePlugin } from './svelte-plugin.js';

// Registered once for the whole test process — the runtime plugin API has no
// unregister. Explicit `generate` so the process-global registration cannot
// surprise any other runtime `.svelte` import in this suite.
const cssContexts: CssContext[] = [];
plugin(
  sveltePlugin({
    generate: 'client',
    dev: false,
    // 'external' for one file proves function results degrade under the
    // runtime loader just like a fixed option; 'injected' for the rest.
    css: (context) => {
      cssContexts.push(context);
      return context.path.endsWith('counter.svelte') ? 'external' : 'injected';
    },
  }),
);

describe('runtime Bun.plugin registration', () => {
  it('imports a component with a <style> block (external CSS degrades to none at runtime)', async () => {
    // Regression test: the runtime loader strips the `bun-svelte:` namespace
    // prefix from onLoad paths and supports no `css` loader — this import
    // crashed before the registry keyed by bare identifiers and external CSS
    // was degraded for the runtime builder.
    const module = await import('../test/fixtures/counter.svelte');

    expect(typeof module.default).toBe('function');
  });

  it('calls a css function per component and applies its injected result', async () => {
    const module = await import('../test/fixtures/composite.svelte');

    expect(typeof module.default).toBe('function');
    const composite = cssContexts.find(({ path }) => path.endsWith('composite.svelte'));
    expect(composite).toMatchObject({ side: 'client' });
    expect(composite!.filename).toBe(composite!.path);
  });

  it('imports a .svelte.ts rune module at runtime', async () => {
    const module = await import('../test/fixtures/counter-state.svelte.ts');

    const counter = module.createCounter(3);
    counter.increment();

    expect(counter.count).toBe(4);
  });

  it('imports a rune module whose name has extra segments', async () => {
    const module = await import('../test/fixtures/counter.svelte.fixture.ts');

    const counter = module.createFixtureCounter(1);
    counter.increment();

    expect(counter.count).toBe(2);
  });

  it('drops a plain type-only import in a rune module but keeps side effects', async () => {
    // A computed specifier keeps `tsc` from following the import: this fixture
    // deliberately violates `verbatimModuleSyntax` with a plain type-only import.
    const specifier = new URL('../test/fixtures/store.svelte.ts', import.meta.url).pathname;
    const module = await import(specifier);

    expect(module.createStore({ sides: 3 }).sides).toBe(3);
    expect((globalThis as Record<string, unknown>)['__side_effect_marker__']).toBe('ran');
  });
});
