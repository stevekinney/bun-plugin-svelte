import { describe, expect, it, spyOn } from 'bun:test';

import {
  compileComponent,
  withScopeSelector,
  type ComponentCompileParameters,
} from './compile-component.js';
import { rejectionMessage } from '../test/compiler-helpers.js';
import { createVirtualCssRegistry } from './virtual-css.js';

const fixturesDirectory = new URL('../test/fixtures/', import.meta.url).pathname;

async function readFixture(name: string): Promise<string> {
  return Bun.file(`${fixturesDirectory}${name}`).text();
}

function parameters(
  overrides: Partial<ComponentCompileParameters> = {},
): ComponentCompileParameters {
  return {
    side: 'client',
    dev: true,
    hmr: false,
    cssMode: 'external',
    filename: '/app/counter.svelte',
    compilerOptions: undefined,
    warningFilter: undefined,
    cssRegistry: createVirtualCssRegistry(),
    ...overrides,
  };
}

describe('compileComponent', () => {
  it('compiles a component to client JS', async () => {
    const source = await readFixture('counter.svelte');

    const result = await compileComponent(source, '/app/counter.svelte', parameters());

    expect(result.loader).toBe('js');
    expect(result.contents).toContain('svelte/internal/client');
  });

  it('compiles a component to server JS without a CSS import', async () => {
    const source = await readFixture('counter.svelte');
    const cssRegistry = createVirtualCssRegistry();

    const result = await compileComponent(
      source,
      '/app/counter.svelte',
      parameters({ side: 'server', cssMode: 'external', cssRegistry }),
    );

    expect(result.contents).toContain('svelte/internal/server');
    expect(result.contents).not.toContain('bun-svelte:');
  });

  it('registers external CSS and appends the virtual import', async () => {
    const source = await readFixture('counter.svelte');
    const cssRegistry = createVirtualCssRegistry();

    const result = await compileComponent(
      source,
      '/app/counter.svelte',
      parameters({ cssRegistry }),
    );

    const match = result.contents.match(/import "(bun-svelte:[^"]+\.css)";/);
    expect(match).not.toBeNull();

    const loaded = cssRegistry.load(match![1]!);
    expect(String(loaded.contents)).toContain('rebeccapurple');
  });

  it('does not append a CSS import for a component without styles', async () => {
    const source = await readFixture('plain.svelte');

    const result = await compileComponent(source, '/app/plain.svelte', parameters());

    expect(result.contents).not.toContain('bun-svelte:');
  });

  it("'none' mode compiles scoped classes but discards the CSS entirely", async () => {
    const source = await readFixture('counter.svelte');
    const cssRegistry = createVirtualCssRegistry();

    const result = await compileComponent(
      source,
      '/app/counter.svelte',
      parameters({ cssMode: 'none', cssRegistry }),
    );

    expect(result.contents).toContain('svelte-');
    expect(result.contents).not.toContain('bun-svelte:');
    expect(result.contents).not.toContain('append_styles');
  });

  it('passes compilerOptions through — customElement changes the emitted code', async () => {
    const source = await readFixture('plain.svelte');

    const result = await compileComponent(
      source,
      '/app/plain.svelte',
      parameters({ compilerOptions: { customElement: true } }),
    );

    expect(result.contents).toContain('create_custom_element');
  });

  it('customElement components register no external CSS — Svelte inlines shadow-DOM styles', async () => {
    const source = await readFixture('counter.svelte');
    const cssRegistry = createVirtualCssRegistry();

    const result = await compileComponent(
      source,
      '/app/counter.svelte',
      parameters({ compilerOptions: { customElement: true }, cssRegistry }),
    );

    expect(result.contents).not.toContain('bun-svelte:');
  });

  it('compiles <script module> blocks and preserves their exports', async () => {
    const source = await readFixture('module-script.svelte');

    const result = await compileComponent(source, '/app/module-script.svelte', parameters());

    expect(result.contents).toContain('moduleMeta');
    expect(result.contents).toContain('module-meta-export');
  });

  it('suppresses warnings rejected by warningFilter', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const source = await readFixture('warning.svelte');

    await compileComponent(
      source,
      '/app/warning.svelte',
      parameters({ warningFilter: (warning) => !warning.code.startsWith('a11y') }),
    );

    expect(warn).not.toHaveBeenCalled();
  });

  it('injected mode self-injects styles instead of importing CSS', async () => {
    const source = await readFixture('counter.svelte');

    const result = await compileComponent(
      source,
      '/app/counter.svelte',
      parameters({ cssMode: 'injected' }),
    );

    expect(result.contents).toContain('append_styles');
    expect(result.contents).not.toContain('bun-svelte:');
  });

  it('emits HMR glue only when requested', async () => {
    const source = await readFixture('plain.svelte');

    const withHmr = await compileComponent(source, '/app/plain.svelte', parameters({ hmr: true }));
    const withoutHmr = await compileComponent(
      source,
      '/app/plain.svelte',
      parameters({ hmr: false }),
    );

    expect(withHmr.contents).toContain('import.meta.hot');
    expect(withoutHmr.contents).not.toContain('import.meta.hot');
  });

  it('uses the rewritten filename for scoped CSS hashing', async () => {
    const source = await readFixture('counter.svelte');

    const first = await compileComponent(
      source,
      '/one/counter.svelte',
      parameters({ filename: 'node_modules/pkg/counter.svelte' }),
    );
    const second = await compileComponent(
      source,
      '/two/counter.svelte',
      parameters({ filename: 'node_modules/pkg/counter.svelte' }),
    );
    const different = await compileComponent(
      source,
      '/three/counter.svelte',
      parameters({ filename: '/three/counter.svelte' }),
    );

    const scopeClass = (contents: string) => contents.match(/svelte-[a-z0-9]+/)?.[0];
    expect(scopeClass(first.contents)).toBe(scopeClass(second.contents)!);
    expect(scopeClass(different.contents)).not.toBe(scopeClass(first.contents));
  });

  it('forwards compiler warnings with positions', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const source = await readFixture('warning.svelte');

    await compileComponent(source, '/app/warning.svelte', parameters());

    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]![0])).toMatch(/^\/app\/warning\.svelte:\d+:\d+: /);
  });

  it('maps compile errors to path:line:column messages', async () => {
    const source = await readFixture('broken.svelte');

    const message = await rejectionMessage(
      compileComponent(source, '/app/broken.svelte', parameters()),
    );

    expect(message).toMatch(/^Error: \/app\/broken\.svelte:\d+:\d+: /);
  });

  describe('CSS-only edits under HMR', () => {
    const base = `<script>let n = $state(0);</script>
<button onclick={() => n++}>{n}</button>
<style>
  button { color: red; }
</style>
`;
    // Add a selector for an element that had no styles before.
    const withNewSelector = (source: string) =>
      source
        .replace('<button', '<p>hi</p>\n<button')
        .replace('</style>', '  p { margin: 0; }\n</style>');
    const withNewValue = (source: string) => source.replace('red', 'blue');

    async function javascriptFor(source: string, overrides: Partial<ComponentCompileParameters>) {
      const result = await compileComponent(source, '/app/x.svelte', parameters(overrides));
      return result.contents.replace(/\nimport "bun-svelte:[^"]+";$/, '');
    }

    it('keeps the JavaScript identical when a selector for an unstyled element is added', async () => {
      const options = { side: 'client', hmr: true, cssMode: 'external' } as const;
      const before = await javascriptFor(base.replace('<button', '<p>hi</p>\n<button'), options);
      const after = await javascriptFor(withNewSelector(base), options);

      expect(after).toBe(before);
    });

    it('keeps the JavaScript identical when a property value changes', async () => {
      const options = { side: 'client', hmr: true, cssMode: 'external' } as const;

      expect(await javascriptFor(withNewValue(base), options)).toBe(
        await javascriptFor(base, options),
      );
    });

    it('still extracts the new CSS', async () => {
      const cssRegistry = createVirtualCssRegistry();
      const result = await compileComponent(
        withNewSelector(base),
        '/app/x.svelte',
        parameters({ side: 'client', hmr: true, cssMode: 'external', cssRegistry }),
      );

      const specifier = result.contents.match(/import "(bun-svelte:[^"]+)";/)![1]!;
      const css = String(cssRegistry.load(specifier).contents);
      expect(css).toContain('margin: 0');
      expect(css).toContain('color: red');
    });

    it.each([
      ['without HMR', { side: 'client', hmr: false, cssMode: 'external' }],
      ['for the server', { side: 'server', hmr: true, cssMode: 'external' }],
      ['with injected CSS', { side: 'client', hmr: true, cssMode: 'injected' }],
      ['with CSS discarded', { side: 'client', hmr: true, cssMode: 'none' }],
    ] as const)('leaves the source alone %s', async (_name, options) => {
      const before = await javascriptFor(base.replace('<button', '<p>hi</p>\n<button'), options);
      const after = await javascriptFor(withNewSelector(base), options);

      // Without the injection the new selector adds the scoping class to <p>.
      expect(after).not.toBe(before);
    });
  });
});

describe('withScopeSelector', () => {
  it('appends an empty universal rule inside the style block, on the same line', () => {
    const source = '<p>x</p>\n<style>\n  p { color: red; }\n</style>\n';

    expect(withScopeSelector(source)).toBe(
      '<p>x</p>\n<style>\n  p { color: red; }\n *{}</style>\n',
    );
  });

  it('leaves a component without styles unchanged', () => {
    expect(withScopeSelector('<p>x</p>')).toBe('<p>x</p>');
  });

  it('does not touch a script that merely mentions a closing style tag', () => {
    const source = '<script>const text = "</style>";</script>\n<p>{text}</p>';

    expect(withScopeSelector(source)).toBe(source);
  });

  it('leaves source the parser rejects for the compiler to report', () => {
    const source = '<p>{</p>\n<style>p { color: red; }</style>';

    expect(withScopeSelector(source)).toBe(source);
  });
});
