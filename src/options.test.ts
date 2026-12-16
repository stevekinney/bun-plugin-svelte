import { describe, expect, it } from 'bun:test';

import {
  hashPath,
  moduleCompilerOptions,
  resolveCssMode,
  runeModuleFilter,
  resolveCompileFilename,
  resolveDev,
  resolveHmr,
  resolveSide,
  shouldScopeEveryElement,
  validateOptions,
} from './options.js';

describe('validateOptions', () => {
  it('accepts an empty object', () => {
    expect(() => validateOptions({})).not.toThrow();
  });

  it('accepts a fully specified options object', () => {
    expect(() =>
      validateOptions({
        generate: 'client',
        dev: true,
        css: 'injected',
        hmr: false,
        compileFilename: (path: string) => path,
      }),
    ).not.toThrow();
  });

  it.each([null, undefined, 'client', 42])('rejects non-object input %p', (value) => {
    expect(() => validateOptions(value)).toThrow(TypeError);
  });

  it('rejects an invalid generate value', () => {
    expect(() => validateOptions({ generate: 'universal' })).toThrow(/generate/);
  });

  it('rejects an invalid css value', () => {
    expect(() => validateOptions({ css: 'inline' })).toThrow(/css/);
  });

  it('rejects a non-boolean dev value', () => {
    expect(() => validateOptions({ dev: 'yes' })).toThrow(/dev/);
  });

  it('rejects a non-boolean hmr value', () => {
    expect(() => validateOptions({ hmr: 1 })).toThrow(/hmr/);
  });

  it('rejects a non-function compileFilename', () => {
    expect(() => validateOptions({ compileFilename: 'rename' })).toThrow(/compileFilename/);
  });
});

describe('resolveDev', () => {
  it('prefers the explicit option', () => {
    expect(resolveDev({ dev: false })).toBe(false);
    expect(resolveDev({ dev: true })).toBe(true);
  });

  it('falls back to NODE_ENV', () => {
    const original = process.env['NODE_ENV'];
    try {
      process.env['NODE_ENV'] = 'production';
      expect(resolveDev({})).toBe(false);

      process.env['NODE_ENV'] = 'development';
      expect(resolveDev({})).toBe(true);
    } finally {
      if (original === undefined) {
        delete process.env['NODE_ENV'];
      } else {
        process.env['NODE_ENV'] = original;
      }
    }
  });

  // Bun only resolves Svelte's esm-env `development` export condition when
  // NODE_ENV is exactly 'development'. If `dev` defaulted to anything else in
  // these branches, the compiler would emit dev-mode `push_element()` calls
  // while the runtime resolves its production build, crashing every SSR
  // render with `TypeError: undefined is not an object (evaluating
  // 'context.function[FILENAME]')`. See GitHub issue #4.
  it('defaults to false when NODE_ENV is unset, so compiler output matches the runtime Bun resolves', () => {
    const original = process.env['NODE_ENV'];
    try {
      delete process.env['NODE_ENV'];
      expect(resolveDev({})).toBe(false);
    } finally {
      if (original === undefined) {
        delete process.env['NODE_ENV'];
      } else {
        process.env['NODE_ENV'] = original;
      }
    }
  });

  it("defaults to false when NODE_ENV is 'test', so compiler output matches the runtime Bun resolves", () => {
    const original = process.env['NODE_ENV'];
    try {
      process.env['NODE_ENV'] = 'test';
      expect(resolveDev({})).toBe(false);
    } finally {
      if (original === undefined) {
        delete process.env['NODE_ENV'];
      } else {
        process.env['NODE_ENV'] = original;
      }
    }
  });
});

describe('resolveSide', () => {
  it('prefers the explicit generate option over everything', () => {
    expect(resolveSide({ generate: 'server' }, { side: 'client' }, 'browser')).toBe('server');
  });

  it('uses the dev server side hint when no option is set', () => {
    expect(resolveSide({}, { side: 'client' }, 'node')).toBe('client');
    expect(resolveSide({}, { side: 'server' }, 'browser')).toBe('server');
  });

  it('ignores a malformed side hint', () => {
    expect(resolveSide({}, { side: 'universal' as never }, 'browser')).toBe('client');
  });

  it('infers client from a browser target', () => {
    expect(resolveSide({}, {}, 'browser')).toBe('client');
  });

  it('infers server from node and bun targets', () => {
    expect(resolveSide({}, {}, 'node')).toBe('server');
    expect(resolveSide({}, {}, 'bun')).toBe('server');
  });

  it('falls back to server when nothing is known', () => {
    expect(resolveSide({}, {}, undefined)).toBe('server');
  });
});

describe('resolveHmr', () => {
  it('is never enabled for server compiles', () => {
    expect(resolveHmr({ hmr: true }, { hmr: true }, 'server', true)).toBe(false);
  });

  it('prefers the explicit option', () => {
    expect(resolveHmr({ hmr: false }, { hmr: true }, 'client', true)).toBe(false);
    expect(resolveHmr({ hmr: true }, {}, 'client', false)).toBe(true);
  });

  it('uses the dev server hint when no option is set', () => {
    expect(resolveHmr({}, { hmr: true }, 'client', false)).toBe(true);
    expect(resolveHmr({}, { hmr: false }, 'client', true)).toBe(false);
  });

  it('derives from the dev flag otherwise', () => {
    expect(resolveHmr({}, {}, 'client', true)).toBe(true);
    expect(resolveHmr({}, {}, 'client', false)).toBe(false);
  });
});

describe('resolveCompileFilename', () => {
  it('defaults to the path unchanged', () => {
    expect(resolveCompileFilename({}, '/app/counter.svelte')).toBe('/app/counter.svelte');
  });

  it('applies the rewrite hook', () => {
    const options = {
      compileFilename: (path: string) => path.replace('/workspace/', 'node_modules/pkg/'),
    };
    expect(resolveCompileFilename(options, '/workspace/counter.svelte')).toBe(
      'node_modules/pkg/counter.svelte',
    );
  });
});

describe('hashPath', () => {
  it('is stable for the same input', () => {
    expect(hashPath('/a/b.svelte')).toBe(hashPath('/a/b.svelte'));
  });

  it('differs for different inputs', () => {
    expect(hashPath('/a/b.svelte')).not.toBe(hashPath('/c/b.svelte'));
  });
});

describe('rune module filter', () => {
  it.each([
    'a.svelte.js',
    'a.svelte.ts',
    'a.svelte.test.ts',
    'a.svelte.spec.js',
    'a.svelte.fixture.ts',
    '/app/src/deep.dir/counter.svelte.test.ts',
  ])('matches %s', (path) => {
    expect(runeModuleFilter.test(path)).toBe(true);
  });

  it.each(['a.svelte', 'a.ts', 'a.svelte.css', 'a.svelte.tsx', 'a.svelte/b.ts', 'a.svelte.d/x.ts'])(
    'does not match %s',
    (path) => {
      expect(runeModuleFilter.test(path)).toBe(false);
    },
  );
});

describe('compilerOptions validation', () => {
  it.each([['text'], [42], [null], [true], [['array']]])(
    'rejects %p as compilerOptions with a TypeError',
    (value) => {
      expect(() => validateOptions({ compilerOptions: value })).toThrow(TypeError);
      expect(() => validateOptions({ compilerOptions: value })).toThrow(
        /options\.compilerOptions must be an object/,
      );
    },
  );

  it.each([
    ['filename', 'compileFilename'],
    ['generate', 'generate'],
    ['css', 'css'],
    ['dev', 'dev'],
    ['hmr', 'hmr'],
  ])('rejects the plugin-owned key %s and names options.%s', (key, option) => {
    const options = { compilerOptions: { [key]: 'x' } };

    expect(() => validateOptions(options)).toThrow(TypeError);
    expect(() => validateOptions(options)).toThrow(
      `options.compilerOptions.${key} is managed by the plugin; use options.${option} instead`,
    );
  });

  it('accepts every Svelte option the plugin does not own', () => {
    expect(() =>
      validateOptions({
        compilerOptions: {
          rootDir: '/app',
          cssHash: () => 'x',
          preserveWhitespace: true,
          experimental: { async: true },
        },
      }),
    ).not.toThrow();
  });
});

describe('hook validation', () => {
  it.each(['preprocess', 'transform'])('rejects a non-function %s', (field) => {
    expect(() => validateOptions({ [field]: 'nope' })).toThrow(
      `options.${field} must be a function`,
    );
  });

  it('accepts a function for css and rejects other values', () => {
    expect(() => validateOptions({ css: () => 'none' })).not.toThrow();
    expect(() => validateOptions({ css: 'sometimes' })).toThrow(TypeError);
  });
});

describe('resolveCssMode', () => {
  const context = { path: '/app/a.svelte', filename: 'a.svelte', side: 'client' as const };

  it('defaults to external', () => {
    expect(resolveCssMode({}, context, true)).toBe('external');
  });

  it('passes a fixed mode through', () => {
    expect(resolveCssMode({ css: 'injected' }, context, true)).toBe('injected');
  });

  it('calls a function with the file context', () => {
    const seen: unknown[] = [];
    const css = (received: unknown) => {
      seen.push(received);
      return 'none' as const;
    };

    expect(resolveCssMode({ css: css as any }, context, true)).toBe('none');
    expect(seen).toEqual([context]);
  });

  it('degrades external to none without a CSS loader, for fixed values and function results', () => {
    expect(resolveCssMode({ css: 'external' }, context, false)).toBe('none');
    expect(resolveCssMode({ css: () => 'external' }, context, false)).toBe('none');
    expect(resolveCssMode({ css: () => 'injected' }, context, false)).toBe('injected');
  });

  it.each([[undefined], ['bogus'], [3]])(
    'rejects a function result of %p naming the file',
    (value) => {
      expect(() => resolveCssMode({ css: () => value as any }, context, true)).toThrow(
        /options\.css returned .* for \/app\/a\.svelte; expected/,
      );
    },
  );
});

describe('moduleCompilerOptions', () => {
  it('returns nothing when there are no compiler options', () => {
    expect(moduleCompilerOptions(undefined)).toEqual({});
  });

  it('keeps only the options compileModule understands', () => {
    expect(
      moduleCompilerOptions({
        rootDir: '/app',
        experimental: { async: true },
        preserveWhitespace: true,
        runes: true,
      }),
    ).toEqual({ rootDir: '/app', experimental: { async: true } });
  });

  it('skips undefined values', () => {
    expect(moduleCompilerOptions({ rootDir: undefined } as any)).toEqual({});
  });
});

describe('shouldScopeEveryElement', () => {
  it('is true only for client code with HMR and external CSS', () => {
    expect(shouldScopeEveryElement('client', true, 'external')).toBe(true);
    expect(shouldScopeEveryElement('server', true, 'external')).toBe(false);
    expect(shouldScopeEveryElement('client', false, 'external')).toBe(false);
    expect(shouldScopeEveryElement('client', true, 'injected')).toBe(false);
    expect(shouldScopeEveryElement('client', true, 'none')).toBe(false);
  });
});
