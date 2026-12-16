import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { componentCount, writeComponents } from '../test/lifecycle/components.js';

const repositoryRoot = new URL('../', import.meta.url).pathname;

/**
 * The worker pool must never keep a process alive. A script that builds with
 * the plugin, or a test run that preloads it, ends when its own work ends.
 * Hanging is the failure, so each case runs in a child process under a
 * deadline and is killed if it overruns.
 *
 * The deadline is 60 seconds. Each child takes about 1 to 2 seconds
 * (measured 0.8 to 2.2 seconds for the build script and 0.7 to 1.0 seconds for
 * the test run on a loaded laptop), so the bound is more than an order of
 * magnitude above the run time: slow CI cannot trip it, and a hang, which
 * never ends, always does.
 */
const exitDeadlineMilliseconds = 60_000;

async function runWithinDeadline(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, exitDeadlineMilliseconds);

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(timer);

  return { stdout, stderr, exitCode, timedOut };
}

describe('process lifecycle with the worker pool', () => {
  it('lets a script that runs one Bun.build exit by itself', async () => {
    const result = await runWithinDeadline(
      ['bun', join(repositoryRoot, 'test/lifecycle/build-with-pool.ts')],
      repositoryRoot,
    );

    expect(result.timedOut, result.stderr).toBe(false);
    expect(result.exitCode, result.stderr).toBe(0);
    // Exiting cleanly proves nothing if the pool never ran.
    expect(JSON.parse(result.stdout.trim())).toEqual({
      success: true,
      jobs: componentCount,
      replies: componentCount,
    });
  });

  it('lets a bun test run with the plugin preloaded exit by itself', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bun-svelte-lifecycle-'));
    try {
      const names = await writeComponents(directory);
      await symlink(join(repositoryRoot, 'node_modules'), join(directory, 'node_modules'));
      await writeFile(
        join(directory, 'preload.ts'),
        [
          `import '${repositoryRoot}test/lifecycle/worker-spy.ts';`,
          `const { sveltePlugin } = await import('${repositoryRoot}src/index.ts');`,
          'Bun.plugin(sveltePlugin({ dev: false }));',
        ].join('\n'),
      );
      await writeFile(
        join(directory, 'components.test.ts'),
        [
          "import { expect, it } from 'bun:test';",
          `import { workerCounts } from '${repositoryRoot}test/lifecycle/worker-spy.ts';`,
          "it('imports every component, in a worker', async () => {",
          `  const modules = await Promise.all([${names.map((name) => `import('./${name}.svelte')`).join(', ')}]);`,
          `  expect(modules).toHaveLength(${names.length});`,
          '  expect(workerCounts.replies).toBeGreaterThan(0);',
          '});',
        ].join('\n'),
      );

      const result = await runWithinDeadline(
        ['bun', 'test', '--preload', './preload.ts'],
        directory,
      );

      expect(result.timedOut, result.stderr).toBe(false);
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
