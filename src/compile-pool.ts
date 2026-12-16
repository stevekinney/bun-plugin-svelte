import { availableParallelism } from 'node:os';

import type { ComponentCompileJob, ComponentCompileOutcome } from './compile-core.js';
import { resolvePoolSize } from './options.js';

/** A fixed-size set of compile workers. */
export type CompilePool = {
  /**
   * Start the workers if they are not running yet. Resolves when every worker
   * has loaded the compiler (or the pool has given up on them). Callers that
   * only want the workers started can ignore the promise: a worker accepts
   * jobs while it is still loading and works through them once it has.
   */
  warm: () => Promise<void>;
  /**
   * Compile one component in a worker. Returns `undefined` when no worker can
   * take it right now (all busy, or the pool has failed), so the
   * caller compiles it in-process; the returned promise rejects if the worker
   * dies mid-compile.
   */
  run: (job: ComponentCompileJob) => Promise<ComponentCompileOutcome> | undefined;
  /** Stop every worker and decline all later jobs. */
  terminate: () => void;
};

/** What the pool tells a worker, and what it hears back. */
export type WorkerRequest = { id: number; job: ComponentCompileJob };
export type WorkerReply = { id: number; outcome: ComponentCompileOutcome } | { ready: true };

type Pending = {
  resolve: (outcome: ComponentCompileOutcome) => void;
  reject: (error: Error) => void;
};

type Slot = {
  worker: Worker;
  markReady: () => void;
  pending: Map<number, Pending>;
};

export type CompilePoolOptions = {
  /** Number of workers to run. */
  size: number;
  /** Script each worker runs. */
  workerUrl: URL;
  /** Start a worker. Defaults to `new Worker(url)`. */
  createWorker?: (url: URL) => Worker;
  /** Told once, the first time a worker fails and the pool gives up. */
  onFailure?: (error: Error) => void;
};

/**
 * Create a pool of compile workers. Workers start on the first `warm`, so a
 * plugin that never needs one costs nothing, and each job goes to the worker
 * with the fewest jobs in flight. A worker is handed jobs before it has
 * finished loading the compiler: the main thread only hears that it is ready
 * when it stops compiling, so waiting for the announcement would mean never
 * using the pool.
 *
 * A worker is only referenced while it has a job in flight: an idle pool never
 * keeps the process alive, so a build script or test run exits on its own
 * without anyone having to terminate the pool.
 *
 * Any worker failure (the script is missing, it crashes, it exits) is final:
 * the pool rejects what that worker held, stops all its workers, and declines
 * every later job, so the plugin carries on in-process instead of retrying a
 * broken worker for every file.
 */
export function createCompilePool(poolOptions: CompilePoolOptions): CompilePool {
  const { size, workerUrl, createWorker = (url: URL) => new Worker(url), onFailure } = poolOptions;

  let slots: Slot[] = [];
  let nextId = 0;
  let failed = false;

  function fail(error: Error): void {
    if (failed) return;
    failed = true;
    onFailure?.(error);

    const stopped = slots;
    slots = [];
    for (const slot of stopped) {
      slot.worker.terminate();
      for (const pending of slot.pending.values()) pending.reject(error);
      slot.pending.clear();
      slot.markReady();
    }
  }

  function spawn(): Slot {
    const worker = createWorker(workerUrl);
    const { promise: ready, resolve: markReady } = Promise.withResolvers<void>();
    const slot: Slot = { worker, markReady, pending: new Map() };
    readiness.push(ready);

    worker.addEventListener('message', (event: MessageEvent<WorkerReply>) => {
      if ('ready' in event.data) {
        slot.markReady();
        return;
      }

      const { id, outcome } = event.data;
      const pending = slot.pending.get(id);
      slot.pending.delete(id);
      if (slot.pending.size === 0) worker.unref();
      pending?.resolve(outcome);
    });
    worker.addEventListener('error', (event: ErrorEvent) => {
      fail(new Error(`Svelte compile worker failed: ${event.message}`));
    });
    worker.addEventListener('close', () => {
      fail(new Error('Svelte compile worker exited unexpectedly'));
    });
    worker.unref();

    return slot;
  }

  let readiness: Promise<void>[] = [];

  /** The worker with the fewest jobs in flight. */
  function leastBusy(): Slot | undefined {
    let best: Slot | undefined;
    for (const slot of slots) {
      if (best === undefined || slot.pending.size < best.pending.size) best = slot;
    }
    return best;
  }

  return {
    async warm() {
      if (failed) return;
      if (slots.length === 0) {
        readiness = [];
        slots = Array.from({ length: size }, spawn);
      }
      await Promise.all(readiness);
    },

    run(job) {
      const slot = leastBusy();
      if (slot === undefined) return undefined;

      return new Promise((resolve, reject) => {
        const id = nextId++;
        slot.pending.set(id, { resolve, reject });
        slot.worker.ref();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
        slot.worker.postMessage({ id, job } satisfies WorkerRequest);
      });
    },

    terminate() {
      fail(new Error('Svelte compile pool terminated'));
    },
  };
}

let sharedPool: CompilePool | undefined;

/**
 * The pool every plugin instance in this process shares, so a default-exported
 * plugin and one made with options do not each start their own workers. The
 * worker script sits next to this module: `dist/compile-worker.js` once built,
 * `src/compile-worker.ts` when running from source.
 */
export function sharedCompilePool(): CompilePool {
  sharedPool ??= createCompilePool({
    size: resolvePoolSize(availableParallelism()),
    workerUrl: new URL('./compile-worker.js', import.meta.url),
    onFailure: (error) => {
      // oxlint-disable-next-line no-console -- the console IS the warnings channel here
      console.warn(`${error.message}; compiling on the main thread instead.`);
    },
  });
  return sharedPool;
}
