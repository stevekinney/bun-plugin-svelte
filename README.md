# @lostgradient/bun-plugin-svelte

A Bun plugin for Svelte 5—compile `.svelte` components and `.svelte.(js|ts)` rune modules (including names like `counter.svelte.test.ts`) with `Bun.build()`, the runtime `Bun.plugin()`, or Bun's fullstack dev server (with HMR). Client and server (SSR) output, two CSS delivery modes, no preprocessors required: Svelte 5 compiles `<script lang="ts">` natively.

## Install

```sh
bun add -D @lostgradient/bun-plugin-svelte svelte
```

Requires Bun ≥ 1.3 and Svelte 5.

## Dev server (`bun index.html`)

Bun's fullstack dev server bundles the scripts and stylesheets referenced by an HTML entry. Register the plugin in `bunfig.toml` and point Bun at your page:

```toml
[serve.static]
plugins = ["@lostgradient/bun-plugin-svelte"]
```

```html
<!-- index.html -->
<!doctype html>
<html>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

```ts
// main.ts
import { mount } from 'svelte';

import Application from './application.svelte';

mount(Application, { target: document.getElementById('root')! });
```

```sh
bun index.html
```

Editing a component hot-reloads it in place: the dev server tells the plugin which side it is bundling and the Svelte compiler emits its own `import.meta.hot` glue. The same works from `Bun.serve()`:

```ts
import index from './index.html';

Bun.serve({
  routes: { '/': index },
  development: { hmr: true, console: true },
});
```

A runnable version of this app lives in [`example/`](./example).

## Bundler (`Bun.build`)

```ts
import { sveltePlugin } from '@lostgradient/bun-plugin-svelte';

await Bun.build({
  entrypoints: ['./src/main.ts'],
  outdir: './dist',
  target: 'browser',
  plugins: [sveltePlugin({ generate: 'client' })],
});
```

### Server-side rendering

Compile the same components for the server side and render them with `svelte/server`:

```ts
import { render } from 'svelte/server';
import { sveltePlugin } from '@lostgradient/bun-plugin-svelte';

await Bun.build({
  entrypoints: ['./src/application.svelte'],
  outdir: './dist/server',
  target: 'bun',
  plugins: [sveltePlugin({ generate: 'server' })],
});

const { default: Application } = await import('./dist/server/application.js');
const { head, body } = render(Application);
```

Client and server are two independent compilations of the same source—bundle each side separately, exactly as Vite and SvelteKit do.

### Hydrating server-rendered markup

`render()` alone only gets you a string. To make the page interactive without throwing away the markup you just rendered, the client entry has to call `hydrate()` from `svelte`, not `mount()`. `mount()` does not know or care whether `target` already has server-rendered children—it always builds a fresh DOM tree and inserts it, so the SSR markup is not replaced, it is duplicated: two copies of the component sit in the DOM side by side, the second one is the only one wired up to state, and there is no error to tell you it happened.

```ts
// client entry
import { hydrate } from 'svelte';

import Application from './application.svelte';
import { props } from './props.ts';

hydrate(Application, { target: document.getElementById('root')!, props });
```

Pass the server and client the same `props` value—a mismatch between what `render()` used and what `hydrate()` receives is the most common way to get a hydration warning, since the client re-derives its initial state from `props` rather than reading it back out of the DOM. A runnable version of this round trip—a server build with `sveltePlugin({ generate: 'server' })`, a client build with `sveltePlugin({ generate: 'client' })`, and a shared props module imported by both—lives in [`example/hydrate.ts`](./example/hydrate.ts).

## Runtime (`Bun.plugin`)

Register the plugin at runtime—for example in a `bun test` preload—and import `.svelte` files directly:

```ts
// preload.ts (wired up via bunfig.toml's `preload`)
import { plugin } from 'bun';
import { sveltePlugin } from '@lostgradient/bun-plugin-svelte';

plugin(sveltePlugin({ generate: 'client' }));
```

### Testing with `bun test`

Name test files that use runes `*.svelte.test.ts` (or `*.svelte.test.js`), the convention Svelte's testing docs prescribe: any name with `.svelte.` followed by extra dotted segments and then `js` or `ts` is compiled as a rune module, so `counter.svelte.test.ts` can use `$state` directly. Bun still discovers it as a test file because the name contains `.test.`.

Mounting a component takes two more things, because `mount()` is not available on the server:

- **`--conditions=browser`**: under Bun's default conditions `import { mount } from 'svelte'` resolves to Svelte's server build and throws `lifecycle_function_unavailable`. Run `bun test --conditions=browser` so it resolves to the client build.
- **A DOM**: the client build needs `document` and `window`, which Bun does not provide. Register one in the same preload, for example with `@happy-dom/global-registrator`:

```ts
// preload.ts
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { plugin } from 'bun';
import { sveltePlugin } from '@lostgradient/bun-plugin-svelte';

GlobalRegistrator.register();
plugin(sveltePlugin({ generate: 'client' }));
```

```toml
# bunfig.toml
[test]
preload = ["./preload.ts"]
```

```ts
// button.test.ts
import { expect, test } from 'bun:test';
import { flushSync, mount, unmount } from 'svelte';

import Button from './button.svelte';

test('mounts a component and updates the DOM', () => {
  const target = document.createElement('div');
  document.body.append(target);
  const application = mount(Button, { target, props: { label: 'Clicked' } });

  target.querySelector('button')!.click();
  flushSync();

  expect(target.textContent).toBe('Clicked: 1');
  unmount(application);
});
```

Run it with `bun test --conditions=browser`. Without the flag the import throws; without the DOM it throws `ReferenceError` for `window`.

## Options

| Option            | Type                                 | Default                      | What it does                                                                                                         |
| ----------------- | ------------------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `generate`        | `'client' \| 'server'`               | inferred (see below)         | Which side to compile for.                                                                                           |
| `dev`             | `boolean`                            | `NODE_ENV === 'development'` | Dev-mode compiler checks and richer runtime errors.                                                                  |
| `css`             | `'injected' \| 'external' \| 'none'` | `'external'`                 | `'external'` extracts CSS into a real stylesheet asset; `'injected'` delivers styles from JS; `'none'` discards CSS. |
| `hmr`             | `boolean`                            | dev-server hint, else `dev`  | Whether the compiler emits hot-reload glue. Never applied to server compiles.                                        |
| `compileFilename` | `(path: string) => string`           | identity                     | Rewrite the filename the compiler sees. Scoped-CSS class hashes derive from it—see below.                            |
| `warningFilter`   | `(warning) => boolean`               | all warnings printed         | Return `false` to suppress a warning, e.g. `(w) => !w.code.startsWith('a11y')`. Components and rune modules.         |
| `compilerOptions` | `Pick<CompileOptions, …>`            | —                            | Pass-through for `customElement`, `runes`, and `namespace`. Components only—`compileModule` accepts none.            |

When `generate` is not set, the side comes from the dev server's per-request hint, then from the build target (`browser` → client, `node`/`bun` → server), and finally falls back to `server`—the runtime `Bun.plugin()` builder exposes no build config to infer from.

Bun only applies Svelte's `development` export condition when `NODE_ENV` is exactly `'development'`, and there's no `bunfig.toml` key that sets it. The `bun --conditions development` flag changes module resolution only—it does not set `NODE_ENV`—so on its own it gives you Svelte's development runtime while your components still compile without dev-mode checks. If you need dev-mode internals under some other `NODE_ENV`, pair the flag with an explicit `sveltePlugin({ dev: true })`, or just set `NODE_ENV=development` and get both sides from one switch.

### `compileFilename`

Svelte derives scoped-CSS class names (`svelte-abc123`) from the compiler `filename`. If the same component is compiled once from a workspace checkout path and once from its published `node_modules` path—a common setup when a component library's server bundle and client bundle resolve the source differently—the class hashes disagree and hydration produces unstyled markup. `compileFilename` lets you normalize both paths to a single canonical string so both compilations agree.

### CSS modes

In `'external'` mode (the default) the plugin registers each component's extracted CSS as a virtual `bun-svelte:*.css` module and appends an import to the compiled JS; Bun bundles it into a real `.css` artifact (and the dev server serves it as a stylesheet). Server compiles never emit CSS imports—SSR output has nowhere to load a stylesheet from. Under the runtime `Bun.plugin()` loader, which supports no CSS loader at all, external mode degrades to `'none'` automatically.

In `'injected'` mode the compiled JS delivers its own styles—appended to the document at runtime on the client, and collected into `render()`'s `head` during SSR. This makes `'injected'` the right choice for SSR-only deployments that never ship a client stylesheet.

In `'none'` mode components compile with scoped class names but the CSS is discarded entirely—for component libraries whose stylesheets are built and shipped out of band (per-component CSS sidecars, a design-system cascade), where an auto-emitted stylesheet would duplicate rules.

One special case: with `compilerOptions: { customElement: true }`, Svelte always inlines styles into the element's shadow DOM and the `css` option is bypassed—no external CSS ever exists for custom elements.

For an app that mixes hydrated pages with pages that ship no client JavaScript at all, the thing to know is that a _server_ compile in `'external'` mode emits no CSS—there is no client bundle for those pages to pull a stylesheet into—so rendering with the server build alone leaves zero-JS pages unstyled. That is a limitation of using only the server compilation, not of `'external'` itself: a client-target build still emits the stylesheet as its own `.css` artifact, so you can run one purely to extract that file, drop the JavaScript it produces, and `<link>` the stylesheet from your SSR HTML. That keeps CSS cacheable and separately versioned, at the cost of a second build step and having to wire the asset up yourself.

`'injected'` avoids that wiring: `render()` computes the `<style>` tag on the server and puts it directly in `head`, so the CSS arrives as static HTML with no client JS required to run, and the same mode appends styles at runtime for the hydrated pages. That makes `'injected'` the path of least resistance for a mixed app, and the extracted-stylesheet route above the one to reach for when you want the caching. `'none'` plus a stylesheet built out of band is for when you don't want the plugin managing delivery at all, such as a component library whose consumers already own their CSS pipeline.

### The `svelte` export condition

Packages that ship raw component source behind a `"svelte"` condition in their `exports` map (the convention `@sveltejs/package` produces) resolve to that source when you pass the condition to your build—the plugin then compiles it with your options:

```ts
await Bun.build({
  entrypoints: ['./src/main.ts'],
  target: 'browser',
  conditions: ['svelte'],
  plugins: [sveltePlugin({ generate: 'client' })],
});
```

You must pass `conditions: ['svelte']` yourself: a plugin cannot add it for you, because Bun snapshots the build config before plugins run (and the dev server and runtime loader expose no conditions configuration at all).

That condition applies to whichever build passes it—typically the client build only, since a server build usually wants the library's prebuilt `node` output rather than its raw source. When a dependency ships both—a `svelte` condition pointing at source and a `node` condition pointing at a prebuilt server bundle—the client compiles the library from source while the server imports the already-compiled bundle: two different inputs for the same component. Without scoped styles that's harmless. With them, it is exactly the mismatch [`compileFilename`](#compilefilename) exists to fix: the prebuilt server bundle already has its class hashes baked in from whatever filename compiled it, and `compileFilename` on your client build is the only side you can still adjust—rewrite the client's filename to match the one the prebuilt bundle was compiled with, and the two agree.

### TypeScript and `.svelte` imports

Svelte ships an ambient `declare module '*.svelte'` in its own types, so `import Application from './application.svelte'` type-checks as long as `svelte`'s types are part of your program (importing anything from `svelte` in the same project is enough). For precise per-component prop types, use `svelte-check`, which understands component internals.

Use `import type` for imports that are only types. In a component's `<script lang="ts">`, Svelte strips TypeScript itself and keeps a plain `import { Shape } from './types'` even when `Shape` is only an interface, so the bundler then fails with `No matching export` (or `SyntaxError: Export named 'Shape' not found` at runtime). Write `import type { Shape } from './types'` (or `import { type Shape }`) instead; this is Svelte's documented contract, and the plugin does not change component output. Rune modules (`.svelte.ts`) are more forgiving: the plugin trims imports that are only used as types there.

Errors and warnings in a `.svelte.ts` rune module report the line and column of your original source, even when type-only declarations or comments precede them.

## Not supported

- **Preprocessors** (Sass, PostCSS in `<style>`, `svelte-preprocess`): Svelte 5 handles TypeScript natively; anything else is out of scope for now.
- **Svelte 4 and earlier.**
- **Source maps** for compiled components: Bun's plugin API has no channel for layered source maps from `onLoad` results yet.
- The dev-server contract (`side`/`hmr` hints on load arguments) is not part of Bun's typed API; it is covered by unit tests against hand-built arguments and verified manually against the real dev server.

## License

MIT
