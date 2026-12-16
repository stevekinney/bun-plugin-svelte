import { describe, expect, it } from 'bun:test';

import type { SvelteOptions } from './index.js';
import {
  compiler,
  fixture,
  fixturesDirectory,
  rejectionMessage,
} from '../test/compiler-helpers.js';

/** Run `body` with `process.cwd()` set to `directory`, restoring it afterwards. */
async function withWorkingDirectory<Result>(
  directory: string,
  body: () => Promise<Result>,
): Promise<Result> {
  const original = process.cwd();
  process.chdir(directory);
  try {
    return await body();
  } finally {
    process.chdir(original);
  }
}

function scopedClassName(contents: string): string {
  return contents.match(/svelte-[a-z0-9]+/)![0];
}

describe('compilerOptions types', () => {
  it('accepts experimental.async, cssHash, rootDir, preserveWhitespace, and fragments', () => {
    const options: SvelteOptions = {
      compilerOptions: {
        experimental: { async: true },
        cssHash: ({ hash, css }) => `x-${hash(css)}`,
        rootDir: '/app',
        preserveWhitespace: true,
        fragments: 'tree',
      },
    };

    expect(options.compilerOptions?.rootDir).toBe('/app');
  });

  it('rejects plugin-owned keys at compile time', () => {
    // The assertions are the @ts-expect-error lines: `typecheck:test` fails if
    // any of them stops being a type error. Validation rejects them at runtime too.
    const rejected: SvelteOptions[] = [
      // @ts-expect-error `generate` belongs to options.generate
      { compilerOptions: { generate: 'client' } },
      // @ts-expect-error `css` belongs to options.css
      { compilerOptions: { css: 'injected' } },
      // @ts-expect-error `filename` belongs to options.compileFilename
      { compilerOptions: { filename: 'a.svelte' } },
      // @ts-expect-error `dev` belongs to options.dev
      { compilerOptions: { dev: true } },
      // @ts-expect-error `hmr` belongs to options.hmr
      { compilerOptions: { hmr: true } },
    ];

    expect(rejected).toHaveLength(5);
  });
});

describe('experimental.async', () => {
  const asyncOptions = { compilerOptions: { experimental: { async: true } } };

  it('compiles a component using await only with experimental.async', async () => {
    const request = { path: fixture('async-component.svelte') };

    expect(await rejectionMessage(compiler().compileComponent(request))).toMatch(
      /experimental_async/,
    );
    const result = await compiler(asyncOptions).compileComponent(request);
    expect(result.contents).toContain('async');
  });

  it('compiles a rune module using await only with experimental.async', async () => {
    const request = { path: fixture('async-module.svelte.ts') };

    expect(await rejectionMessage(compiler().compileModule(request))).toMatch(/experimental_async/);
    const result = await compiler(asyncOptions).compileModule(request);
    expect(result.contents).toContain('read');
  });
});

describe('compilerOptions.rootDir', () => {
  const request = { path: fixture('counter.svelte') };

  it('gives the same scoped class name under different working directories', async () => {
    const options = { css: 'injected', compilerOptions: { rootDir: fixturesDirectory } } as const;
    const fromRoot = await withWorkingDirectory('/', () =>
      compiler(options).compileComponent(request),
    );
    const fromFixtures = await withWorkingDirectory(fixturesDirectory, () =>
      compiler(options).compileComponent(request),
    );

    expect(scopedClassName(fromRoot.contents)).toBe(scopedClassName(fromFixtures.contents));
  });

  /**
   * Svelte reads `process.cwd()` once, when its compiler module loads, so a
   * default can only be observed from a fresh process started in each directory.
   */
  async function classNameFromFreshProcess(
    cwd: string,
    compilerOptions: object | undefined,
  ): Promise<string> {
    const script = `
      import { createSvelteCompiler } from ${JSON.stringify(new URL('./index.ts', import.meta.url).pathname)};
      const compiler = createSvelteCompiler(
        { generate: 'client', dev: false, css: 'injected', compilerOptions: ${JSON.stringify(compilerOptions)} },
        { config: {} },
      );
      const { contents } = await compiler.compileComponent({ path: ${JSON.stringify(request.path)} });
      console.log(contents.match(/svelte-[a-z0-9]+/)[0]);
    `;
    const child = Bun.spawn([process.execPath, '-e', script], { cwd, stdout: 'pipe' });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return output.trim();
  }

  it('leaves the default untouched: class names follow the working directory', async () => {
    const fromRoot = await classNameFromFreshProcess('/', undefined);
    const fromFixtures = await classNameFromFreshProcess(fixturesDirectory, undefined);
    const explicitRoot = await classNameFromFreshProcess('/', { rootDir: '/' });

    expect(fromRoot).not.toBe(fromFixtures);
    expect(fromRoot).toBe(explicitRoot);
  });

  it('makes class names independent of the working directory of the process', async () => {
    const compilerOptions = { rootDir: fixturesDirectory };

    expect(await classNameFromFreshProcess('/', compilerOptions)).toBe(
      await classNameFromFreshProcess(fixturesDirectory, compilerOptions),
    );
  });

  it('reaches rune modules too', async () => {
    const result = await compiler({
      compilerOptions: { rootDir: fixturesDirectory },
    }).compileModule({ path: fixture('counter-state.svelte.ts') });

    expect(result.loader).toBe('js');
  });
});
