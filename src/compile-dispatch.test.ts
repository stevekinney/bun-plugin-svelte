import { describe, expect, it } from 'bun:test';

import { buildHost, fixture } from '../test/compiler-helpers.js';
import type { ComponentCompileJob, ComponentCompileOutcome } from './compile-core.js';
import type { CompilePool } from './compile-pool.js';
import type { SvelteOptions } from './options.js';
import { createCompiler } from './svelte-compiler.js';

/** A pool that records what it was asked to do and answers with `run`. */
function recordingPool(run: CompilePool['run']) {
  const calls = { warm: 0, run: 0 };
  const pool: CompilePool = {
    warm: async () => {
      calls.warm++;
    },
    run: (job) => {
      calls.run++;
      return run(job);
    },
    terminate: () => {},
  };
  return { pool, calls };
}

const workerResult: ComponentCompileOutcome = {
  ok: true,
  code: '/* compiled in the worker */',
  css: null,
  warnings: [],
};

async function compileOnce(options: SvelteOptions, pool: CompilePool, threshold = 1) {
  const compiler = createCompiler({ dev: false, generate: 'client', ...options }, buildHost, {
    getPool: () => pool,
    threshold,
  });
  return compiler.compileComponent({ path: fixture('plain.svelte') });
}

describe('where a component compiles', () => {
  it('uses the worker when the build is large enough', async () => {
    const { pool, calls } = recordingPool(async () => workerResult);

    const result = await compileOnce({}, pool);

    expect(result.contents).toBe('/* compiled in the worker */');
    expect(calls).toEqual({ warm: 1, run: 1 });
  });

  it('stays on the main thread below the threshold, without touching the pool', async () => {
    const { pool, calls } = recordingPool(async () => workerResult);

    const result = await compileOnce({}, pool, 2);

    expect(result.contents).toContain('svelte/internal/client');
    expect(calls).toEqual({ warm: 0, run: 0 });
  });

  it('counts compiles waiting at once, and stops counting them when they finish', async () => {
    const { pool, calls } = recordingPool(async () => workerResult);
    const compiler = createCompiler({ dev: false, generate: 'client' }, buildHost, {
      getPool: () => pool,
      threshold: 2,
    });
    const request = { path: fixture('plain.svelte') };

    await Promise.all([compiler.compileComponent(request), compiler.compileComponent(request)]);
    expect(calls.run).toBe(1);

    await compiler.compileComponent(request);
    expect(calls.run).toBe(1);
  });

  it('stays on the main thread when the user opts out', async () => {
    const { pool, calls } = recordingPool(async () => workerResult);

    await compileOnce({ workers: false }, pool);

    expect(calls).toEqual({ warm: 0, run: 0 });
  });

  it('stays on the main thread when compilerOptions holds a function', async () => {
    const { pool, calls } = recordingPool(async () => workerResult);

    const result = await compileOnce(
      { compilerOptions: { cssHash: ({ hash, css }) => `x-${hash(css)}` } },
      pool,
    );

    expect(result.contents).toContain('svelte/internal/client');
    expect(calls).toEqual({ warm: 0, run: 0 });
  });

  it('still uses the worker when only plugin-level options are functions', async () => {
    const { pool, calls } = recordingPool(async () => workerResult);

    await compileOnce(
      {
        compileFilename: (path) => path,
        warningFilter: () => true,
        css: () => 'external',
        preprocess: (source) => source,
        transform: (code) => code,
      },
      pool,
    );

    expect(calls.run).toBe(1);
  });

  it('compiles on the main thread when the pool has no worker to take the job', async () => {
    const { pool, calls } = recordingPool(() => undefined);

    const result = await compileOnce({}, pool);

    expect(result.contents).toContain('svelte/internal/client');
    expect(calls.run).toBe(1);
  });

  it('compiles on the main thread again when the worker dies mid-compile', async () => {
    const { pool } = recordingPool(() => Promise.reject(new Error('worker died')));

    const result = await compileOnce({}, pool);

    expect(result.contents).toContain('svelte/internal/client');
  });

  it('runs the plugin-level functions on the main thread around a worker compile', async () => {
    const seen: ComponentCompileJob[] = [];
    const { pool } = recordingPool(async (job) => {
      seen.push(job);
      return workerResult;
    });
    const events: string[] = [];

    const result = await compileOnce(
      {
        compileFilename: (path) => {
          events.push('compileFilename');
          return `renamed:${path}`;
        },
        preprocess: (source) => {
          events.push('preprocess');
          return `${source}\n<!-- pre -->`;
        },
        transform: (code) => {
          events.push('transform');
          return `${code}\n/* post */`;
        },
      },
      pool,
    );

    expect(events).toEqual(['compileFilename', 'preprocess', 'transform']);
    expect(seen[0]!.source).toEndWith('<!-- pre -->');
    expect(seen[0]!.filename).toStartWith('renamed:');
    expect(result.contents).toBe('/* compiled in the worker */\n/* post */');
  });
});
