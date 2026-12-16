import { describe, expect, it } from 'bun:test';

import {
  deserializeError,
  runComponentCompile,
  serializeError,
  withScopeSelector,
  type ComponentCompileJob,
} from './compile-core.js';
import { isSvelteCompileError } from './errors.js';

function job(source: string, overrides: Partial<ComponentCompileJob> = {}): ComponentCompileJob {
  return {
    source,
    side: 'client',
    dev: false,
    hmr: false,
    scopeEveryElement: false,
    css: 'external',
    filename: '/app/example.svelte',
    compilerOptions: undefined,
    ...overrides,
  };
}

describe('runComponentCompile', () => {
  it('returns the compiled code, extracted CSS, and warnings as plain data', () => {
    const outcome = runComponentCompile(
      job('<img src="cat.png" /><p>hello</p><style>p { color: red; }</style>'),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.code).toContain('svelte/internal/client');
    expect(outcome.css).toContain('color: red');
    expect(outcome.warnings.map((warning) => warning.code)).toEqual(['a11y_missing_attribute']);
    // A worker clones the outcome; cloning must not lose or reject anything.
    expect(structuredClone(outcome)).toEqual(outcome);
  });

  it('reports no stylesheet for a component without one, or when CSS is injected', () => {
    const plain = runComponentCompile(job('<p>hello</p>'));
    const injected = runComponentCompile(
      job('<p>hi</p><style>p{color:red}</style>', { css: 'injected' }),
    );

    expect(plain).toMatchObject({ ok: true, css: null });
    expect(injected).toMatchObject({ ok: true, css: null });
    expect(injected.ok && injected.code).toContain('color:red');
  });

  it('passes compilerOptions through and honors dev', () => {
    const outcome = runComponentCompile(
      job('<p>hello</p>', { compilerOptions: { preserveComments: true }, dev: true }),
    );

    expect(outcome.ok && outcome.code).toContain('$.FILENAME');
  });

  it('makes every element match the scoping class when asked', () => {
    const source = '<p>one</p><span>two</span><style>p { color: red; }</style>';

    const plain = runComponentCompile(job(source));
    const scoped = runComponentCompile(job(source, { scopeEveryElement: true }));

    expect(plain.ok && plain.code).not.toBe(scoped.ok && scoped.code);
    expect(scoped.ok && scoped.css).toContain('*');
  });

  it('returns a failed outcome with the error flattened instead of throwing', () => {
    const outcome = runComponentCompile(job('<div>{</div>'));

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.name).toBe('CompileError');
    expect(outcome.error.fields['code']).toBeString();
    expect(structuredClone(outcome)).toEqual(outcome);
    expect(isSvelteCompileError(deserializeError(outcome.error))).toBe(true);
  });
});

describe('serializeError and deserializeError', () => {
  it('flattens anything that is not an object to a message', () => {
    expect(serializeError('plain string')).toEqual({
      name: 'Error',
      message: 'plain string',
      fields: {},
    });
  });

  it('falls back to a default name and message for odd objects', () => {
    expect(serializeError({ name: 3, message: 4, stack: 5 })).toEqual({
      name: 'Error',
      message: 'Unknown error',
      stack: undefined,
      fields: {},
    });
  });

  it('rebuilds an ordinary error with its name, stack, and extra fields', () => {
    const original = Object.assign(new RangeError('out of range'), { code: 'E_RANGE' });

    const rebuilt = deserializeError(serializeError(original)) as RangeError & { code: string };

    expect(rebuilt).toBeInstanceOf(Error);
    expect(rebuilt.name).toBe('RangeError');
    expect(rebuilt.message).toBe('out of range');
    expect(rebuilt.stack).toBe(original.stack);
    expect(rebuilt.code).toBe('E_RANGE');
  });

  it('rebuilds an error that carried no stack without inventing one', () => {
    const rebuilt = deserializeError({ name: 'Error', message: 'bare', fields: {} }) as Error;

    expect(rebuilt.message).toBe('bare');
  });

  it('rebuilds a Svelte compile error as a plain object with the same fields', () => {
    const rebuilt = deserializeError({
      name: 'CompileError',
      message: 'nope',
      fields: { code: 'some_code', start: { line: 2, column: 3 } },
    });

    expect(rebuilt).toEqual({
      name: 'CompileError',
      message: 'nope',
      code: 'some_code',
      start: { line: 2, column: 3 },
    });
  });
});

describe('withScopeSelector', () => {
  it('appends an empty universal rule inside the style block, on the same line', () => {
    const source = '<p>x</p>\n<style>\n  p { color: red; }\n</style>\n';

    expect(withScopeSelector(source)).toBe(
      '<p>x</p>\n<style>\n  p { color: red; }\n *{}</style>\n',
    );
  });

  it('leaves a component without styles unchanged', () => {
    expect(withScopeSelector('<p>x</p>')).toBe('<p>x</p>');
  });

  it('does not touch a script that merely mentions a closing style tag', () => {
    const source = '<script>const text = "</style>";</script>\n<p>{text}</p>';

    expect(withScopeSelector(source)).toBe(source);
  });

  it('leaves source the parser rejects for the compiler to report', () => {
    const source = '<p>{</p>\n<style>p { color: red; }</style>';

    expect(withScopeSelector(source)).toBe(source);
  });
});
