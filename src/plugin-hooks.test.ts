import { describe, expect, it, spyOn } from 'bun:test';

import { fixture } from '../test/compiler-helpers.js';
import { sveltePlugin, type SvelteOptions } from './index.js';

async function build(options: SvelteOptions, entrypoint: string, target: 'browser' | 'bun') {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await Bun.build({
      entrypoints: [entrypoint],
      target,
      external: ['svelte', 'svelte/*'],
      plugins: [sveltePlugin({ dev: false, ...options })],
      throw: false,
    });
    const javascript = result.outputs.find((output) => output.path.endsWith('.js'));

    return {
      success: result.success,
      logs: result.logs.map(String).join('\n'),
      javascript: javascript === undefined ? '' : await javascript.text(),
      hasCss: result.outputs.some((output) => output.path.endsWith('.css')),
    };
  } finally {
    warn.mockRestore();
    error.mockRestore();
  }
}

describe('css function under Bun.build', () => {
  it('chooses a mode per file: injected for one component, none for the other', async () => {
    const css = ({ path }: { path: string }) =>
      path.endsWith('composite.svelte') ? 'injected' : 'none';

    const result = await build({ generate: 'client', css }, fixture('composite.svelte'), 'browser');

    expect(result.success).toBe(true);
    expect(result.hasCss).toBe(false);
    expect(result.javascript).toContain('darkorchid');
  });

  it('keeps an external result external, emitting a stylesheet', async () => {
    const result = await build(
      { generate: 'client', css: () => 'external' },
      fixture('counter.svelte'),
      'browser',
    );

    expect(result.success).toBe(true);
    expect(result.hasCss).toBe(true);
  });

  it('fails the build with an error naming the file when the result is invalid', async () => {
    const result = await build(
      { generate: 'client', css: () => 'bogus' as any },
      fixture('counter.svelte'),
      'browser',
    );

    expect(result.success).toBe(false);
    expect(result.logs).toContain('options.css returned "bogus"');
    expect(result.logs).toContain('counter.svelte');
  });
});

describe('preprocess under Bun.build', () => {
  const rejectStyleBlocks: SvelteOptions['preprocess'] = (source) => {
    if (/<style[\s>]/.test(source)) throw new Error('<style> blocks are not allowed here');
    return undefined;
  };

  it('fails the build for a rejected component, naming the path', async () => {
    const result = await build(
      { generate: 'client', preprocess: rejectStyleBlocks },
      fixture('counter.svelte'),
      'browser',
    );

    expect(result.success).toBe(false);
    expect(result.logs).toContain('<style> blocks are not allowed here');
    expect(result.logs).toContain('counter.svelte');
  });

  it('builds a component the hook accepts', async () => {
    const result = await build(
      { generate: 'client', preprocess: rejectStyleBlocks },
      fixture('plain.svelte'),
      'browser',
    );

    expect(result.success).toBe(true);
  });

  it('can rewrite a rune module before it is compiled', async () => {
    const result = await build(
      {
        generate: 'client',
        preprocess: (source, { kind }) =>
          kind === 'module' ? source.replace('createCounter', 'createRewrittenCounter') : undefined,
      },
      fixture('counter-state.svelte.ts'),
      'browser',
    );

    expect(result.success).toBe(true);
    expect(result.javascript).toContain('createRewrittenCounter');
  });
});

describe('transform under Bun.build', () => {
  it('rewrites server output while the client build keeps its CSS import', async () => {
    const transform: SvelteOptions['transform'] = (code, { side }) =>
      side === 'server'
        ? `${code}\nexport const rewritten = true;`
        : code.replace('Count:', 'Total:');

    const server = await build({ transform }, fixture('counter.svelte'), 'bun');
    const client = await build(
      { generate: 'client', transform },
      fixture('counter.svelte'),
      'browser',
    );

    expect(server.javascript).toContain('var rewritten = true;');
    expect(client.success).toBe(true);
    expect(client.javascript).toContain('Total: ');
    expect(client.hasCss).toBe(true);
  });

  it('keeps the CSS import even when the transform discards the compiled code', async () => {
    const result = await build(
      { generate: 'client', transform: () => 'export default function stub() {}' },
      fixture('counter.svelte'),
      'browser',
    );

    expect(result.success).toBe(true);
    expect(result.hasCss).toBe(true);
  });
});
