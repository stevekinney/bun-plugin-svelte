import { runComponentCompile } from './compile-core.js';
import { attachCompileWorker, type WorkerScope } from './compile-worker-handler.js';

declare const self: WorkerScope;

attachCompileWorker(self, runComponentCompile);
