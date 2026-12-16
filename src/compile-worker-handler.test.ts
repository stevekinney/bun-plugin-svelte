import { describe, expect, it } from 'bun:test';

import type { ComponentCompileJob, ComponentCompileOutcome } from './compile-core.js';
import type { WorkerRequest } from './compile-pool.js';
import { attachCompileWorker, type WorkerScope } from './compile-worker-handler.js';

const job = { source: '<p>x</p>' } as ComponentCompileJob;
const outcome: ComponentCompileOutcome = { ok: true, code: 'code', css: null, warnings: [] };

function fakeScope(posted: unknown[]) {
  let listener: ((event: MessageEvent<WorkerRequest>) => void) | undefined;
  const scope: WorkerScope = {
    addEventListener: (_type, registered) => {
      listener = registered;
    },
    postMessage: (message) => posted.push(message),
  };
  return {
    scope,
    deliver: (data: WorkerRequest) => listener?.({ data } as MessageEvent<WorkerRequest>),
  };
}

describe('attachCompileWorker', () => {
  it('announces readiness once attached', () => {
    const posted: unknown[] = [];
    const { scope } = fakeScope(posted);

    attachCompileWorker(scope, () => outcome);

    expect(posted).toEqual([{ ready: true }]);
  });

  it('answers each job with its compile outcome under the same id', () => {
    const posted: unknown[] = [];
    const received: ComponentCompileJob[] = [];
    const { scope, deliver } = fakeScope(posted);
    attachCompileWorker(scope, (incoming) => {
      received.push(incoming);
      return outcome;
    });

    deliver({ id: 7, job });

    expect(received).toEqual([job]);
    expect(posted.at(-1)).toEqual({ id: 7, outcome });
  });
});
