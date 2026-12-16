import { describe, expect, it } from 'bun:test';

import { compiler, fixture, rejectionMessage, runtimeHost } from '../test/compiler-helpers.js';

describe('css function', () => {
  it('is called with the path, compiler filename, and side', async () => {
    const seen: unknown[] = [];
    await compiler({
      generate: 'server',
      compileFilename: () => 'renamed.svelte',
      css: (context) => {
        seen.push(context);
        return 'none';
      },
    }).compileComponent({ path: fixture('counter.svelte') });

    expect(seen).toEqual([
      { path: fixture('counter.svelte'), filename: 'renamed.svelte', side: 'server' },
    ]);
  });

  it('chooses the mode per file', async () => {
    const options = {
      css: ({ path }: { path: string }) => (path.endsWith('counter.svelte') ? 'injected' : 'none'),
    } as const;

    const injected = await compiler(options).compileComponent({ path: fixture('counter.svelte') });
    const discarded = await compiler(options).compileComponent({
      path: fixture('composite.svelte'),
      source: '<p>hi</p><style>p { color: red; }</style>',
    });

    expect(injected.contents).toContain('append_styles');
    expect(discarded.contents).not.toContain('append_styles');
    expect(discarded.contents).not.toContain('bun-svelte:');
  });

  it('degrades an external result to none under the runtime loader', async () => {
    const result = await compiler({ css: () => 'external' }, runtimeHost).compileComponent({
      path: fixture('counter.svelte'),
    });

    expect(result.contents).not.toContain('bun-svelte:');
  });

  it('keeps an external result external under a build', async () => {
    const result = await compiler({ css: () => 'external' }).compileComponent({
      path: fixture('counter.svelte'),
    });

    expect(result.contents).toContain('import "bun-svelte:');
  });

  it('rejects an invalid result with an error naming the file', async () => {
    expect(
      await rejectionMessage(
        compiler({ css: () => 'bogus' as any }).compileComponent({
          path: fixture('counter.svelte'),
        }),
      ),
    ).toContain(`options.css returned "bogus" for ${fixture('counter.svelte')}`);
  });

  it('names the file when the function itself throws', async () => {
    expect(
      await rejectionMessage(
        compiler({
          css: () => {
            throw new Error('no css today');
          },
        }).compileComponent({ path: fixture('counter.svelte') }),
      ),
    ).toContain(`${fixture('counter.svelte')}: css hook failed: no css today`);
  });

  it('names the file when the function throws a TypeError of its own', async () => {
    const message = await rejectionMessage(
      compiler({
        css: (context) => (context as any).nope.x,
      }).compileComponent({ path: fixture('counter.svelte') }),
    );

    expect(message).toContain(`${fixture('counter.svelte')}: css hook failed:`);
  });
});

describe('preprocess', () => {
  it('receives the source and context, and may replace the source', async () => {
    const seen: unknown[] = [];
    const result = await compiler({
      preprocess: (source, context) => {
        seen.push({ source, context });
        return '<p>replaced</p>';
      },
    }).compileComponent({ path: fixture('counter.svelte') });

    expect(result.contents).toContain('replaced');
    expect(seen).toEqual([
      {
        source: await Bun.file(fixture('counter.svelte')).text(),
        context: {
          path: fixture('counter.svelte'),
          filename: fixture('counter.svelte'),
          side: 'client',
          kind: 'component',
        },
      },
    ]);
  });

  it('keeps the source when it returns undefined, and may be async', async () => {
    const result = await compiler({
      preprocess: async () => undefined,
    }).compileComponent({ path: fixture('counter.svelte') });

    expect(result.contents).toContain('Count: ');
  });

  it('runs on a request-supplied source', async () => {
    const result = await compiler({
      preprocess: (source) => source.replace('original', 'rewritten'),
    }).compileComponent({ path: '/virtual/a.svelte', source: '<p>original</p>' });

    expect(result.contents).toContain('rewritten');
  });

  it('runs on rune modules before TypeScript is transpiled', async () => {
    const seen: { source: string; kind: string }[] = [];
    const result = await compiler({
      preprocess: (source, context) => {
        seen.push({ source, kind: context.kind });
        return source.replace('createCounter', 'createRenamedCounter');
      },
    }).compileModule({ path: fixture('counter-state.svelte.ts') });

    expect(seen[0]!.kind).toBe('module');
    expect(seen[0]!.source).toContain(': number');
    expect(result.contents).toContain('createRenamedCounter');
  });

  it('surfaces a thrown error with the path (Cinder-style <style> rejection)', async () => {
    const rejectStyleBlocks = compiler({
      preprocess: (source) => {
        if (/<style[\s>]/.test(source)) throw new Error('style blocks are not allowed');
        return undefined;
      },
    });

    expect(
      await rejectionMessage(
        rejectStyleBlocks.compileComponent({ path: fixture('counter.svelte') }),
      ),
    ).toContain(
      `${fixture('counter.svelte')}: preprocess hook failed: style blocks are not allowed`,
    );
    const allowed = await rejectStyleBlocks.compileComponent({ path: fixture('plain.svelte') });
    expect(allowed.loader).toBe('js');
  });

  it('surfaces a non-Error throw', async () => {
    const failure = await rejectionMessage(
      compiler({
        preprocess: () => {
          throw 'plain string';
        },
      }).compileComponent({ path: fixture('plain.svelte') }),
    );

    expect(failure).toContain('preprocess hook failed: plain string');
  });
});

describe('transform', () => {
  it('receives the compiled code and a full context, and may rewrite it', async () => {
    const seen: unknown[] = [];
    const result = await compiler({
      dev: true,
      transform: (code, context) => {
        seen.push(context);
        return `${code}\n// rewritten`;
      },
    }).compileComponent({ path: fixture('plain.svelte') });

    expect(result.contents.endsWith('// rewritten')).toBe(true);
    expect(seen).toEqual([
      {
        path: fixture('plain.svelte'),
        filename: fixture('plain.svelte'),
        side: 'client',
        kind: 'component',
        dev: true,
      },
    ]);
  });

  it('runs before the external CSS import is appended, so the import survives any rewrite', async () => {
    const seen: string[] = [];
    const result = await compiler({
      transform: (code) => {
        seen.push(code);
        return '/* nothing left of the compiled output */';
      },
    }).compileComponent({ path: fixture('counter.svelte') });

    expect(seen[0]).not.toContain('bun-svelte:');
    expect(result.contents).toMatch(
      /^\/\* nothing left of the compiled output \*\/\nimport "bun-svelte:/,
    );
  });

  it('keeps the code when it returns undefined, and may be async', async () => {
    const result = await compiler({ transform: async () => undefined }).compileComponent({
      path: fixture('plain.svelte'),
    });

    expect(result.contents).toContain('svelte/internal/client');
  });

  it('rewrites server output (Cinder-style identity rewrite)', async () => {
    const result = await compiler({
      generate: 'server',
      transform: (code, { side }) =>
        side === 'server' ? code.replace('$$renderer', '$$renderer /* identity */') : code,
    }).compileComponent({ path: fixture('plain.svelte') });

    expect(result.contents).toContain('/* identity */');
  });

  it('runs on rune modules with kind module', async () => {
    const kinds: string[] = [];
    const result = await compiler({
      transform: (code, { kind }) => {
        kinds.push(kind);
        return `${code}\nexport const marker = 1;`;
      },
    }).compileModule({ path: fixture('counter-state.svelte.ts') });

    expect(kinds).toEqual(['module']);
    expect(result.contents).toContain('export const marker = 1;');
  });

  it('surfaces a thrown error with the path', async () => {
    expect(
      await rejectionMessage(
        compiler({
          transform: () => {
            throw new Error('rewrite failed');
          },
        }).compileModule({ path: fixture('counter-state.svelte.ts') }),
      ),
    ).toContain(`${fixture('counter-state.svelte.ts')}: transform hook failed: rewrite failed`);
  });
});
