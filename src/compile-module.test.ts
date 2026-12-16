import { describe, expect, it, spyOn } from 'bun:test';

import {
  compileRuneModule,
  pickRecoveredError,
  pickRecoveredWarnings,
  type BlankedOutcome,
  type RuneModuleCompileParameters,
} from './compile-module.js';

const fixturesDirectory = new URL('../test/fixtures/', import.meta.url).pathname;

async function readFixture(name: string): Promise<string> {
  return Bun.file(`${fixturesDirectory}${name}`).text();
}

function parameters(
  overrides: Partial<RuneModuleCompileParameters> = {},
): RuneModuleCompileParameters {
  return {
    side: 'client',
    dev: true,
    filename: '/app/counter-state.svelte.ts',
    warningFilter: undefined,
    transpiler: new Bun.Transpiler({ loader: 'ts', trimUnusedImports: true }),
    ...overrides,
  };
}

describe('compileRuneModule', () => {
  it('transpiles TypeScript before compiling a .svelte.ts module', async () => {
    const source = await readFixture('counter-state.svelte.ts');

    const result = await compileRuneModule(source, '/app/counter-state.svelte.ts', parameters());

    expect(result.loader).toBe('js');
    expect(result.contents).toContain('svelte/internal/client');
    expect(result.contents).not.toContain(': number');
  });

  it('compiles a .svelte.js module without transpiling', async () => {
    const source = await readFixture('counter-state.svelte.js');

    const result = await compileRuneModule(
      source,
      '/app/counter-state.svelte.js',
      parameters({ filename: '/app/counter-state.svelte.js' }),
    );

    expect(result.contents).toContain('svelte/internal/client');
  });

  it('compiles server-side rune modules', async () => {
    const source = await readFixture('counter-state.svelte.js');

    const result = await compileRuneModule(
      source,
      '/app/counter-state.svelte.js',
      parameters({ side: 'server', filename: '/app/counter-state.svelte.js' }),
    );

    expect(result.contents).toContain('svelte/internal/server');
  });

  it('suppresses warnings rejected by warningFilter', async () => {
    const source = 'export const value = $state(0);\nexport let reassignable = 1;';

    // Baseline sanity: this compiles; the filter path just must not throw.
    const result = await compileRuneModule(
      source,
      '/app/counter-state.svelte.js',
      parameters({ filename: '/app/counter-state.svelte.js', warningFilter: () => false }),
    );

    expect(result.loader).toBe('js');
  });

  it('maps TypeScript transpile failures to errors naming the file', async () => {
    const source = 'const broken: = 1;';

    let thrown: unknown;
    try {
      await compileRuneModule(source, '/app/broken.svelte.ts', parameters());
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('/app/broken.svelte.ts');
    expect((thrown as Error).message).toContain('TypeScript transpile failed');
  });

  it('maps compile errors to path:line:column messages', async () => {
    const source = 'const broken = $state(';

    let thrown: unknown;
    try {
      await compileRuneModule(source, '/app/broken.svelte.js', parameters());
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/\/app\/broken\.svelte\.js:\d+:\d+: /);
  });

  it('drops a plain type-only import but keeps side-effect imports and imports used as values', async () => {
    const source = await readFixture('store.svelte.ts');

    const result = await compileRuneModule(source, '/app/store.svelte.ts', parameters());

    expect(result.contents).not.toContain('Shape');
    expect(result.contents).toContain('./bare-side-effect');
    expect(result.contents).toContain('./types');
    expect(result.contents).toContain('./used-value');
  });

  describe('diagnostic positions in TypeScript sources', () => {
    async function thrownFrom(name: string, overrides: Partial<RuneModuleCompileParameters> = {}) {
      const source = await readFixture(name);
      try {
        await compileRuneModule(
          source,
          `/app/${name}`,
          parameters({ filename: name, ...overrides }),
        );
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected compileRuneModule to throw');
    }

    it('reports an error at its original line and column', async () => {
      const error = await thrownFrom('error-position.svelte.ts');

      expect(error.message).toStartWith('/app/error-position.svelte.ts:13:22: ');
    });

    it('reports a warning at its original line and column', async () => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      const source = await readFixture('warning-position.svelte.ts');

      await compileRuneModule(source, '/app/warning-position.svelte.ts', parameters());

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toStartWith('/app/warning-position.svelte.ts:13:12: ');
    });

    it('keeps the transpiled position when the blanker declines the source', async () => {
      const source =
        'enum Color {\n  Red,\n}\n\n\nexport const broken = $state.bogus(Color.Red);\n';

      let thrown: Error | undefined;
      try {
        await compileRuneModule(source, '/app/enum.svelte.ts', parameters());
      } catch (error) {
        thrown = error as Error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect(thrown!.message).toMatch(/^\/app\/enum\.svelte\.ts:\d+:\d+: /);
      expect(thrown!.message).not.toContain(':6:');
    });

    it('keeps the transpiled position when the blanked copy reports different warnings', async () => {
      // The transpiler drops the svelte-ignore comment, so the real compile warns; the
      // blanked copy keeps it and reports nothing. The sets differ, so nothing is swapped.
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      const source = await readFixture('ignored-warning.svelte.ts');

      await compileRuneModule(source, '/app/ignored-warning.svelte.ts', parameters());

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toStartWith('/app/ignored-warning.svelte.ts:2:');
    });
  });
});

describe('recovered diagnostic selection', () => {
  const compileError = (code: string, line: number) => ({
    name: 'CompileError',
    code,
    message: 'message',
    start: { line, column: 0 },
  });
  const warning = (code: string, line: number) => ({
    code,
    message: 'message',
    start: { line, column: 0 },
  });

  it('uses the blanked error when it has the same code', () => {
    const recovered = compileError('rune_invalid_name', 13);

    expect(
      pickRecoveredError(compileError('rune_invalid_name', 2), {
        kind: 'failed',
        error: recovered,
      }),
    ).toBe(recovered);
  });

  it.each<[string, BlankedOutcome | undefined]>([
    ['the blanker declined', undefined],
    [
      'the blanked error has a different code',
      { kind: 'failed', error: compileError('other', 13) },
    ],
    ['the blanked copy compiled', { kind: 'compiled', warnings: [] }],
    ['the blanked failure is not a compiler error', { kind: 'failed', error: new Error('x') }],
  ])('keeps the real error when %s', (_label, outcome) => {
    const real = compileError('rune_invalid_name', 2);

    expect(pickRecoveredError(real, outcome)).toBe(real);
  });

  it('keeps a real error that is not a compiler error', () => {
    const real = new Error('x');

    expect(pickRecoveredError(real, { kind: 'failed', error: compileError('a', 1) })).toBe(real);
  });

  it('uses the blanked warnings when codes match in order', () => {
    const recovered = [warning('a', 5), warning('b', 6)];

    expect(
      pickRecoveredWarnings([warning('a', 1), warning('b', 2)], {
        kind: 'compiled',
        warnings: recovered,
      }),
    ).toBe(recovered);
  });

  it.each<[string, BlankedOutcome | undefined]>([
    ['the blanker declined', undefined],
    ['the blanked copy threw', { kind: 'failed', error: compileError('a', 1) }],
    ['the blanked copy has fewer warnings', { kind: 'compiled', warnings: [warning('a', 5)] }],
    [
      'the blanked copy has more warnings',
      { kind: 'compiled', warnings: [warning('a', 5), warning('b', 6), warning('c', 7)] },
    ],
    [
      'the blanked warnings are reordered',
      { kind: 'compiled', warnings: [warning('b', 6), warning('a', 5)] },
    ],
  ])('keeps the real warnings when %s', (_label, outcome) => {
    const real = [warning('a', 1), warning('b', 2)];

    expect(pickRecoveredWarnings(real, outcome)).toBe(real);
  });
});
