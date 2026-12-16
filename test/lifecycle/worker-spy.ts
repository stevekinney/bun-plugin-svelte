/**
 * Count what the compile workers do, so a lifecycle script can prove the pool
 * ran (a pool that silently falls back to the main thread exits cleanly too).
 * Import this before the plugin: it wraps `Worker` and records `jobs` posted
 * and `replies` received on `globalThis`.
 */
type WorkerCounts = { jobs: number; replies: number };

export const workerCounts: WorkerCounts = { jobs: 0, replies: 0 };

const RealWorker = globalThis.Worker;

globalThis.Worker = class SpiedWorker extends RealWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    this.addEventListener('message', (event: MessageEvent) => {
      if (event.data !== null && typeof event.data === 'object' && 'outcome' in event.data) {
        workerCounts.replies++;
      }
    });
    const post = this.postMessage.bind(this) as (message: unknown, ...rest: never[]) => void;
    this.postMessage = (message: unknown, ...rest: never[]) => {
      if (message !== null && typeof message === 'object' && 'job' in message) workerCounts.jobs++;
      post(message, ...rest);
    };
  }
};
