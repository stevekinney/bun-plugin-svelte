import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import { readdirSync } from 'node:fs';
import type { PluginBuilder } from 'bun';

import { buildHost, fixture, fixturesDirectory } from '../test/compiler-helpers.js';
import { createCompilePool } from './compile-pool.js';
import { createCompiler, createSvelteCompiler, type SvelteCompiler } from './svelte-compiler.js';
import type { SvelteOptions } from './options.js';

/**
 * Worker compilation must be indistinguishable from in-process compilation:
 * the same `onLoad` result, the same registered stylesheet, the same warnings,
 * the same error message. Every case below compiles the same file both ways
 * and compares everything observable, while counting what the pool was asked
 * to do, so a silent fall back to the main thread cannot pass for a worker.
 */

let jobsPosted = 0;
const pool = createCompilePool({
  size: 2,
  workerUrl: new URL('./compile-worker.ts', import.meta.url),
  createWorker: (url) => {
    const worker = new Worker(url);
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (message: unknown, ...rest: never[]) => {
      jobsPosted++;
      return post(message, ...rest);
    };
    return worker;
  },
});
afterAll(() => pool.terminate());

type Observed = {
  contents?: string;
  loader?: string;
  stylesheet?: { contents: string; loader: string } | undefined;
  warnings: string[];
  error?: string;
  errorCause?: unknown;
};

/** Everything an `onLoad` caller can see from compiling one file. */
async function observe(
  compiler: SvelteCompiler,
  request: { path: string; side?: 'client' | 'server'; hmr?: boolean },
): Promise<Observed> {
  let stylesheetLoader: ((args: { path: string }) => unknown) | undefined;
  compiler.registerVirtualCss({
    onResolve: () => {},
    onLoad: (constraints: { namespace?: string }, callback: unknown) => {
      if (constraints.namespace !== undefined) {
        stylesheetLoader = callback as typeof stylesheetLoader;
      }
    },
  } as unknown as Pick<PluginBuilder, 'onLoad' | 'onResolve'>);

  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const observed: Observed = { warnings: [] };
  try {
    const isComponent = request.path.endsWith('.svelte');
    const output = await (isComponent
      ? compiler.compileComponent(request)
      : compiler.compileModule(request));
    observed.contents = output.contents;
    observed.loader = output.loader;

    const specifier = /import "(bun-svelte:[^"]+)";$/.exec(output.contents)?.[1];
    if (specifier !== undefined) {
      observed.stylesheet = (await stylesheetLoader!({ path: specifier })) as {
        contents: string;
        loader: string;
      };
    }
  } catch (error) {
    observed.error = String(error);
    observed.errorCause = (error as Error).cause;
  } finally {
    observed.warnings = warn.mock.calls.map((call) => String(call[0]));
    warn.mockRestore();
  }
  return observed;
}

const hooks: SvelteOptions = {
  preprocess: (source, { kind }) => `${source}\n${kind === 'module' ? '// pre' : '<!-- pre -->'}`,
  transform: (code, { side }) => `${code}\n/* transformed for ${side} */`,
  css: ({ path }) => (path.endsWith('composite.svelte') ? 'injected' : 'external'),
};

const variants: Record<string, SvelteOptions> = {
  'default options': {},
  'preprocess, transform and css function': hooks,
  'a warningFilter that drops everything': { warningFilter: () => false },
  'compilerOptions that cross the boundary': {
    compilerOptions: { rootDir: '/', preserveComments: true },
  },
};

const fixtureNames = readdirSync(fixturesDirectory).filter(
  (name) => /\.svelte(\.\w+)?$/.test(name) && !name.endsWith('.fixture.ts'),
);

describe('worker output identity', () => {
  it('covers every component and rune module fixture', () => {
    expect(fixtureNames).toContain('counter.svelte');
    expect(fixtureNames).toContain('broken.svelte');
    expect(fixtureNames).toContain('warning-position.svelte.ts');
    expect(fixtureNames).toContain('error-position.svelte.ts');
  });

  for (const [label, extra] of Object.entries(variants)) {
    describe(label, () => {
      for (const side of ['client', 'server'] as const) {
        it(`matches in-process compilation of every fixture for the ${side} side`, async () => {
          const options: SvelteOptions = { dev: false, ...extra };
          const inProcess = createSvelteCompiler({ ...options, workers: false }, buildHost);
          const pooled = createCompiler(options, buildHost, { getPool: () => pool, threshold: 1 });

          for (const name of fixtureNames) {
            const before = jobsPosted;
            const request = { path: fixture(name), side };

            const expected = await observe(inProcess, request);
            const actual = await observe(pooled, request);

            expect(actual, `${name} (${side})`).toEqual(expected);
            // Components went to a worker; rune modules always compile here.
            expect(jobsPosted - before, `${name} reached a worker`).toBe(
              name.endsWith('.svelte') ? 1 : 0,
            );
          }
        });
      }
    });
  }

  it('matches for the dev server: HMR glue and every element carrying the scoping class', async () => {
    const options: SvelteOptions = { dev: true };
    const inProcess = createSvelteCompiler({ ...options, workers: false }, buildHost);
    const pooled = createCompiler(options, buildHost, { getPool: () => pool, threshold: 1 });

    for (const name of ['counter.svelte', 'composite.svelte', 'plain.svelte']) {
      const before = jobsPosted;
      const request = { path: fixture(name), side: 'client' as const, hmr: true };

      const expected = await observe(inProcess, request);
      const actual = await observe(pooled, request);

      expect(actual, name).toEqual(expected);
      expect(actual.contents, name).toContain('import.meta.hot');
      expect(jobsPosted - before).toBe(1);
    }
  });

  it('reports compile errors and warnings with the same messages and positions', async () => {
    const inProcess = createSvelteCompiler(
      { dev: false, generate: 'client', workers: false },
      buildHost,
    );
    const pooled = createCompiler({ dev: false, generate: 'client' }, buildHost, {
      getPool: () => pool,
      threshold: 1,
    });

    const brokenExpected = await observe(inProcess, { path: fixture('broken.svelte') });
    const brokenActual = await observe(pooled, { path: fixture('broken.svelte') });
    const warningExpected = await observe(inProcess, { path: fixture('warning.svelte') });
    const warningActual = await observe(pooled, { path: fixture('warning.svelte') });

    // Anchor on the position and the shape, not Svelte's wording or code: this
    // parse error is "Unexpected token (js_parse_error)" in 5.60 and
    // "Unexpected end of input (unexpected_eof)" in 5.61, and the floor job
    // runs both. The identity assertion below is what this test is about.
    expect(brokenExpected.error).toMatch(/broken\.svelte:1:6: [^\n]+\n[\s\S]*\([a-z_]+\)$/);
    expect(brokenActual.error).toBe(brokenExpected.error);
    expect(warningExpected.warnings).toHaveLength(1);
    expect(warningActual.warnings).toEqual(warningExpected.warnings);
  });

  it('recovers original .svelte.ts positions the same way', async () => {
    const inProcess = createSvelteCompiler({ dev: false, workers: false }, buildHost);
    const pooled = createCompiler({ dev: false }, buildHost, { getPool: () => pool, threshold: 1 });

    const errorExpected = await observe(inProcess, { path: fixture('error-position.svelte.ts') });
    const errorActual = await observe(pooled, { path: fixture('error-position.svelte.ts') });
    const warningExpected = await observe(inProcess, {
      path: fixture('warning-position.svelte.ts'),
    });
    const warningActual = await observe(pooled, { path: fixture('warning-position.svelte.ts') });

    expect(errorExpected.error).toContain(':13:22');
    expect(errorActual).toEqual(errorExpected);
    expect(warningExpected.warnings.length).toBeGreaterThan(0);
    expect(warningActual).toEqual(warningExpected);
  });
});
