/**
 * Lifecycle script: one `Bun.build` that crosses the worker threshold, with
 * nothing after it to stop the process. It must exit by itself; a pool that
 * leaves a worker referenced would hang here forever. Prints what the workers
 * did as JSON so the caller can tell the pool actually ran.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeComponents } from './components.js';
import { workerCounts } from './worker-spy.js';

const { sveltePlugin } = await import('../../src/index.js');

const directory = await mkdtemp(join(tmpdir(), 'bun-svelte-lifecycle-'));
try {
  const names = await writeComponents(directory);
  await writeFile(
    join(directory, 'entry.ts'),
    `${names.map((name) => `import ${name} from './${name}.svelte';`).join('\n')}\nconsole.log(${names.join(', ')});\n`,
  );

  const result = await Bun.build({
    entrypoints: [join(directory, 'entry.ts')],
    target: 'browser',
    external: ['svelte', 'svelte/*'],
    plugins: [sveltePlugin({ dev: false })],
    throw: false,
  });

  console.log(JSON.stringify({ success: result.success, ...workerCounts }));
} finally {
  await rm(directory, { recursive: true, force: true });
}
