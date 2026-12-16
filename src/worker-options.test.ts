import { describe, expect, it } from 'bun:test';

import {
  canCompileInWorker,
  MAXIMUM_WORKERS,
  resolvePoolSize,
  shouldCompileInWorker,
  validateOptions,
  WORKER_POOL_THRESHOLD,
} from './options.js';

describe('workers option', () => {
  it('accepts a boolean and rejects anything else', () => {
    expect(() => validateOptions({ workers: false })).not.toThrow();
    expect(() => validateOptions({ workers: 'no' })).toThrow(
      'options.workers must be a boolean, got "no"',
    );
  });
});

describe('canCompileInWorker', () => {
  it('is on by default', () => {
    expect(canCompileInWorker({})).toBe(true);
    expect(
      canCompileInWorker({ compilerOptions: { rootDir: '/app', preserveComments: true } }),
    ).toBe(true);
  });

  it('is off when the user opts out', () => {
    expect(canCompileInWorker({ workers: false })).toBe(false);
    expect(canCompileInWorker({ workers: true })).toBe(true);
  });

  it('is off when compilerOptions holds a function, however deeply', () => {
    expect(canCompileInWorker({ compilerOptions: { cssHash: () => 'hash' } })).toBe(false);
    expect(canCompileInWorker({ compilerOptions: { runes: (() => true) as never } })).toBe(false);
    expect(
      canCompileInWorker({ compilerOptions: { experimental: { async: () => 1 } as never } }),
    ).toBe(false);
  });

  it('stays on when only plugin-level options are functions', () => {
    expect(
      canCompileInWorker({
        compileFilename: (path) => path,
        warningFilter: () => true,
        css: () => 'none',
        preprocess: (source) => source,
        transform: (code) => code,
      }),
    ).toBe(true);
  });
});

describe('shouldCompileInWorker', () => {
  it('needs the configuration to allow it', () => {
    expect(shouldCompileInWorker(false, WORKER_POOL_THRESHOLD * 10)).toBe(false);
  });

  it('needs the default number of compiles waiting', () => {
    expect(shouldCompileInWorker(true, 1)).toBe(false);
    expect(shouldCompileInWorker(true, WORKER_POOL_THRESHOLD - 1)).toBe(false);
    expect(shouldCompileInWorker(true, WORKER_POOL_THRESHOLD)).toBe(true);
  });

  it('takes the threshold as an argument', () => {
    expect(shouldCompileInWorker(true, 2, 3)).toBe(false);
    expect(shouldCompileInWorker(true, 3, 3)).toBe(true);
  });
});

describe('resolvePoolSize', () => {
  it('leaves one thread for the main thread and caps the pool', () => {
    expect(resolvePoolSize(3)).toBe(2);
    expect(resolvePoolSize(4)).toBe(3);
    expect(resolvePoolSize(64)).toBe(MAXIMUM_WORKERS);
  });

  it('starts no workers where fewer than two would run beside the main thread', () => {
    expect(resolvePoolSize(1)).toBe(0);
    expect(resolvePoolSize(2)).toBe(0);
  });
});
