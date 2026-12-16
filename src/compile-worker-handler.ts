import type { ComponentCompileJob, ComponentCompileOutcome } from './compile-core.js';
import type { WorkerReply, WorkerRequest } from './compile-pool.js';

/** The slice of a worker's global scope the compile worker uses. */
export type WorkerScope = {
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ) => void;
  postMessage: (message: WorkerReply) => void;
};

/**
 * Answer every job posted to `scope` with `compile`'s outcome, then announce
 * that the compiler is loaded. The worker script is a one-line shell around
 * this function so that everything it does is tested in-process.
 */
export function attachCompileWorker(
  scope: WorkerScope,
  compile: (job: ComponentCompileJob) => ComponentCompileOutcome,
): void {
  scope.addEventListener('message', (event) => {
    const { id, job } = event.data;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
    scope.postMessage({ id, outcome: compile(job) });
  });

  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
  scope.postMessage({ ready: true });
}
