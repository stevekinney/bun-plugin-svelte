import { afterEach, describe, expect, it } from 'bun:test';

import type { ComponentCompileJob, ComponentCompileOutcome } from './compile-core.js';
import { createCompilePool, sharedCompilePool, type CompilePool } from './compile-pool.js';

const realWorkerUrl = new URL('./compile-worker.ts', import.meta.url);
const job: ComponentCompileJob = {
  source: '<p>hello</p>',
  side: 'client',
  dev: false,
  hmr: false,
  scopeEveryElement: false,
  css: 'external',
  filename: '/app/example.svelte',
  compilerOptions: undefined,
};

/** A `Worker` stand-in that records what the pool does to it and lets a test play the worker's part. */
class FakeWorker {
  posted: { id: number; job: ComponentCompileJob }[] = [];
  referenced = true;
  terminated = false;
  private listeners = new Map<string, ((event: never) => void)[]>();

  postMessage(message: { id: number; job: ComponentCompileJob }) {
    this.posted.push(message);
  }
  ref() {
    this.referenced = true;
  }
  unref() {
    this.referenced = false;
  }
  terminate() {
    this.terminated = true;
  }
  addEventListener(type: string, listener: (event: never) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  private dispatch(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
  announceReady() {
    this.dispatch('message', { data: { ready: true } });
  }
  reply(id: number, outcome: ComponentCompileOutcome) {
    this.dispatch('message', { data: { id, outcome } });
  }
  crash(message: string) {
    this.dispatch('error', { message });
  }
  exit() {
    this.dispatch('close', {});
  }
}

const outcome: ComponentCompileOutcome = { ok: true, code: 'code', css: null, warnings: [] };

function fakePool(size = 2) {
  const workers: FakeWorker[] = [];
  const failures: Error[] = [];
  const pool = createCompilePool({
    size,
    workerUrl: new URL('file:///unused.js'),
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
    onFailure: (error) => failures.push(error),
  });
  return { pool, workers, failures };
}

const livePools: CompilePool[] = [];
afterEach(() => {
  for (const pool of livePools.splice(0)) pool.terminate();
});

describe('createCompilePool with a fake worker', () => {
  it('declines jobs until it has been warmed', () => {
    const { pool } = fakePool();

    expect(pool.run(job)).toBeUndefined();
  });

  it('starts one worker per slot, once, and resolves warm when each announces itself', async () => {
    const { pool, workers } = fakePool(2);

    const warmed = pool.warm();
    void pool.warm();
    expect(workers).toHaveLength(2);

    for (const worker of workers) worker.announceReady();
    await warmed;
  });

  it('sends a job to the least busy worker and resolves with its outcome', async () => {
    const { pool, workers } = fakePool(2);
    void pool.warm();

    const first = pool.run(job);
    const second = pool.run(job);
    const third = pool.run(job);

    expect(workers[0]!.posted.map(({ id }) => id)).toEqual([0, 2]);
    expect(workers[1]!.posted.map(({ id }) => id)).toEqual([1]);

    workers[0]!.reply(0, outcome);
    workers[1]!.reply(1, outcome);
    workers[0]!.reply(2, outcome);
    expect(await Promise.all([first, second, third])).toEqual([outcome, outcome, outcome]);
  });

  it('references a worker only while it has a job in flight', () => {
    const { pool, workers } = fakePool(1);
    void pool.warm();
    const worker = workers[0]!;
    expect(worker.referenced).toBe(false);

    void pool.run(job);
    void pool.run(job);
    expect(worker.referenced).toBe(true);

    worker.reply(0, outcome);
    expect(worker.referenced).toBe(true);
    worker.reply(1, outcome);
    expect(worker.referenced).toBe(false);
  });

  it('ignores a reply for a job it no longer holds', () => {
    const { pool, workers } = fakePool(1);
    void pool.warm();

    expect(() => workers[0]!.reply(99, outcome)).not.toThrow();
  });

  it('fails every worker and rejects what was in flight when one crashes', async () => {
    const { pool, workers, failures } = fakePool(2);
    void pool.warm();
    const running = pool.run(job)!;

    workers[1]!.crash('boom');

    expect(await running.catch((error: Error) => error.message)).toBe(
      'Svelte compile worker failed: boom',
    );
    expect(workers.every((worker) => worker.terminated)).toBe(true);
    expect(failures.map((error) => error.message)).toEqual(['Svelte compile worker failed: boom']);
  });

  it('treats a worker that exits without an error the same way, and reports once', async () => {
    const { pool, workers, failures } = fakePool(2);
    void pool.warm();
    const running = pool.run(job)!;

    workers[0]!.exit();
    workers[1]!.exit();

    expect(await running.catch((error: Error) => error.message)).toBe(
      'Svelte compile worker exited unexpectedly',
    );
    expect(failures).toHaveLength(1);
  });

  it('declines everything after a failure, and does not restart workers', async () => {
    const { pool, workers } = fakePool(1);
    void pool.warm();
    workers[0]!.crash('boom');

    await pool.warm();

    expect(workers).toHaveLength(1);
    expect(pool.run(job)).toBeUndefined();
  });

  it('settles a pending warm when the pool fails before its workers are ready', async () => {
    const { pool, workers } = fakePool(1);
    const warmed = pool.warm();

    workers[0]!.crash('never loaded');

    await warmed;
  });

  it('terminate stops the workers and fails what was running without a failure report', async () => {
    const { pool, workers, failures } = fakePool(1);
    void pool.warm();
    const running = pool.run(job)!;

    pool.terminate();

    expect(await running.catch((error: Error) => error.message)).toBe(
      'Svelte compile pool terminated',
    );
    expect(workers[0]!.terminated).toBe(true);
    expect(failures).toHaveLength(1);
  });

  it('declines every job and starts no worker when the size is zero', async () => {
    const pool = createCompilePool({
      size: 0,
      workerUrl: new URL('file:///unused.js'),
      createWorker: () => {
        throw new Error('no worker should start');
      },
    });

    await pool.warm();

    expect(pool.run(job)).toBeUndefined();
  });

  it('runs without a failure listener', () => {
    const pool = createCompilePool({
      size: 1,
      workerUrl: new URL('file:///unused.js'),
      createWorker: () => new FakeWorker() as unknown as Worker,
    });
    void pool.warm();

    expect(() => pool.terminate()).not.toThrow();
  });
});

describe('createCompilePool with a real worker', () => {
  it('compiles a component on another thread', async () => {
    const pool = createCompilePool({ size: 1, workerUrl: realWorkerUrl });
    livePools.push(pool);
    await pool.warm();

    const result = await pool.run(job)!;

    expect(result.ok && result.code).toContain('svelte/internal/client');
  });

  it('reports a worker script that fails to load, then declines jobs', async () => {
    const failures: Error[] = [];
    const pool = createCompilePool({
      size: 1,
      workerUrl: new URL('../test/fixtures/crashing-worker.ts', import.meta.url),
      onFailure: (error) => failures.push(error),
    });
    livePools.push(pool);

    await pool.warm();

    expect(failures).toHaveLength(1);
    expect(failures[0]!.message).toContain('Svelte compile worker failed');
    expect(pool.run(job)).toBeUndefined();
  });
});

describe('sharedCompilePool', () => {
  it('is one pool for the whole process, and reports a failure on the console', async () => {
    const pool = sharedCompilePool();
    expect(sharedCompilePool()).toBe(pool);
    livePools.push(pool);

    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => warnings.push(message);
    try {
      pool.terminate();
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([
      'Svelte compile pool terminated; compiling on the main thread instead.',
    ]);
  });
});
