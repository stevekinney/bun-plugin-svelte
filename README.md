# @lostgradient/bun-plugin-svelte

A Bun plugin for Svelte 5—compile `.svelte` components and `.svelte.(js|ts)` rune modules (including names like `counter.svelte.test.ts`) with `Bun.build()`, the runtime `Bun.plugin()`, or Bun's fullstack dev server (with HMR). Client and server (SSR) output, three CSS delivery modes (chosen globally or per file), compile hooks, no preprocessors required: Svelte 5 compiles `<script lang="ts">` natively.

## Install

```sh
bun add -D @lostgradient/bun-plugin-svelte svelte
```

Requires Bun ≥ 1.3 and Svelte 5.60 or later.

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

| Option            | Type                                                                        | Default                      | What it does                                                                                                                                                                  |
| ----------------- | --------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generate`        | `'client' \| 'server'`                                                      | inferred (see below)         | Which side to compile for.                                                                                                                                                    |
| `dev`             | `boolean`                                                                   | `NODE_ENV === 'development'` | Dev-mode compiler checks and richer runtime errors.                                                                                                                           |
| `css`             | `'injected' \| 'external' \| 'none' \| (context) => …`                      | `'external'`                 | `'external'` extracts CSS into a real stylesheet asset; `'injected'` delivers styles from JS; `'none'` discards CSS. A function chooses per file—see [CSS modes](#css-modes). |
| `hmr`             | `boolean`                                                                   | dev-server hint, else `dev`  | Whether the compiler emits hot-reload glue. Never applied to server compiles.                                                                                                 |
| `compileFilename` | `(path: string) => string`                                                  | identity                     | Rewrite the filename the compiler sees. Scoped-CSS class hashes derive from it—see [below](#compilefilename-and-rootdir).                                                     |
| `warningFilter`   | `(warning) => boolean`                                                      | all warnings printed         | Return `false` to suppress a warning, e.g. `(w) => !w.code.startsWith('a11y')`. Components and rune modules.                                                                  |
| `compilerOptions` | `Omit<CompileOptions, 'filename' \| 'generate' \| 'css' \| 'dev' \| 'hmr'>` | —                            | Every other Svelte compiler option—see [`compilerOptions`](#compileroptions).                                                                                                 |
| `workers`         | `boolean`                                                                   | `true`                       | Compile components in a pool of worker threads once a build is large enough. `false` always compiles in-process—see [Worker threads](#worker-threads).                        |
| `preprocess`      | `(source, context) => string \| undefined`                                  | —                            | Rewrite or reject a file's source before it compiles. Components and rune modules. See [Hooks](#hooks-preprocess-and-transform).                                              |
| `transform`       | `(code, context) => string \| undefined`                                    | —                            | Rewrite the compiled JavaScript before it is returned. Components and rune modules. See [Hooks](#hooks-preprocess-and-transform).                                             |

When `generate` is not set, the side comes from the dev server's per-request hint, then from the build target (`browser` → client, `node`/`bun` → server), and finally falls back to `server`—the runtime `Bun.plugin()` builder exposes no build config to infer from.

Bun only applies Svelte's `development` export condition when `NODE_ENV` is exactly `'development'`, and there's no `bunfig.toml` key that sets it. The `bun --conditions development` flag changes module resolution only—it does not set `NODE_ENV`—so on its own it gives you Svelte's development runtime while your components still compile without dev-mode checks. If you need dev-mode internals under some other `NODE_ENV`, pair the flag with an explicit `sveltePlugin({ dev: true })`, or just set `NODE_ENV=development` and get both sides from one switch.

### `compileFilename` and `rootDir`

Svelte derives scoped-CSS class names (`svelte-abc123`) from the compiler `filename`, made relative to `rootDir` first. If the same component is compiled once from a workspace checkout path and once from its published `node_modules` path—a common setup when a component library's server bundle and client bundle resolve the source differently—the class hashes disagree and hydration produces unstyled markup. `compileFilename` lets you normalize both paths to a single canonical string so both compilations agree.

`rootDir` is the other half of that hash, and it is easy to miss: Svelte defaults it to the working directory the process _started_ in. Build the same project from two different directories—a monorepo root in CI, a package directory on a laptop—and every class name changes, so a server bundle built in one place cannot hydrate a client bundle built in another. Pin it whenever builds can run from different directories:

```ts
sveltePlugin({ compilerOptions: { rootDir: import.meta.dir } });
```

The plugin does not change Svelte's default (doing so would rename every existing class), so set `rootDir` yourself—and set it to the same value on both the server and client builds. When your `compileFilename` already produces fully canonical filenames that do not sit under the working directory, `rootDir` has nothing left to strip and is not needed.

### `compilerOptions`

`compilerOptions` accepts Svelte's own `CompileOptions` minus the five keys the plugin owns (`filename`, `generate`, `css`, `dev`, `hmr`). The type is `Omit` over Svelte's, so options added in newer Svelte releases are available without a plugin release. That includes `experimental: { async: true }` (`await` in components, Svelte 5.36+), `cssHash`, `rootDir`, `preserveWhitespace`, `preserveComments`, `fragments`, `customElement`, `runes`, and `namespace`.

A non-object value, or one of the owned keys, throws a `TypeError` when the plugin is created; the owned-key message names the top-level option to use instead (`compilerOptions.generate` → `generate`, `compilerOptions.filename` → `compileFilename`).

Rune modules (`.svelte.js`, `.svelte.ts`) receive the subset `compileModule` understands: `rootDir` and `experimental`. The rest are component concerns and are ignored for modules—so `experimental: { async: true }` enables `await` in both components and rune modules.

### Worker threads

Svelte's compiler is synchronous, so on one thread a build takes as long as the sum of its compiles. The plugin therefore compiles components in a pool of worker threads, on by default, once a build is big enough to repay starting them. Pass `workers: false` to compile everything in-process instead:

```ts
sveltePlugin({ workers: false });
```

A component compiles in-process, not in a worker, when any of these holds:

- `workers` is `false`.
- Fewer than 32 components are being compiled at once. Bun starts every import of a module together, so that is the size of a build, and below it starting workers costs about what the parallelism saves. A dev-server edit of one file never uses workers.
- The machine has fewer than three hardware threads. One worker beside the main thread adds no parallelism and still pays to load the compiler, so a 1- or 2-thread machine (a small CI runner or container) compiles in-process.
- `compilerOptions` contains a function (`cssHash`, or `runes` or `customElement` given as functions). Svelte calls those during compilation and a function cannot be sent to a worker.
- A worker fails, for instance because its script is missing. The plugin prints one warning, finishes that build in-process, and does not start the workers again in that process.

Rune modules (`.svelte.js`, `.svelte.ts`) always compile in-process. The plugin-level functions—`compileFilename`, `warningFilter`, `css`, `preprocess`, and `transform`—always run on the main thread, around the worker's compile, so they are free to use closures and they do not disable the pool. Output, warnings, and error messages are identical either way. One difference is by design: a `warningFilter` receives each warning as a plain object that carries Svelte's `toString` and `toJSON` but is not an instance of Svelte's internal warning class, on the main thread as well as in workers.

The pool is shared by every plugin in the process, uses at most three workers, and never keeps the process alive: a build script or a `bun test` run exits on its own when its work is done. On an 8-vCPU machine a 200-component build took roughly a quarter less time with the pool; the benchmark and its raw numbers are in the pull request that added it. Under `Bun.plugin()` in a test run the same rules apply, so a suite that imports 32 or more components at once is compiled in workers too.

### Hooks: `preprocess` and `transform`

Two hooks run around compilation, for components and rune modules alike. Each may be synchronous or return a promise, and each returns `undefined` to keep its input. A hook that throws fails the build for that file with `<path>: <hook> hook failed: <message>`, so the file is always named. The original error is kept as the wrapper's `cause`. The same wrapping applies to a `css` function (`<path>: css hook failed: <message>`), whatever it throws; a `css` function that returns an invalid mode instead fails with a `TypeError` naming the file.

```ts
sveltePlugin({
  // Runs first. For `.svelte.ts` it sees the TypeScript source, before transpiling.
  preprocess(source, { path, filename, side, kind }) {
    if (kind === 'component' && /<style[\s>]/.test(source) && !path.includes('/playground/')) {
      throw new Error('<style> blocks are not allowed outside the playground');
    }
  },
  // Runs on the compiled JavaScript.
  transform(code, { path, filename, side, kind, dev }) {
    return side === 'server' ? code.replace('$$renderer', '$$renderer /* patched */') : undefined;
  },
});
```

`context.path` is the file on disk, `context.filename` is what the Svelte compiler sees (after `compileFilename`), `side` is `'client'` or `'server'`, `kind` is `'component'` or `'module'`, and `transform` also gets the effective `dev` flag.

`transform` runs _before_ the plugin appends the external-CSS import, so it never sees the `bun-svelte:` import and cannot drop it: a component's stylesheet is still delivered however the compiled code is rewritten.

### CSS modes

In `'external'` mode (the default) the plugin registers each component's extracted CSS as a virtual `bun-svelte:*.css` module and appends an import to the compiled JS; Bun bundles it into a real `.css` artifact (and the dev server serves it as a stylesheet). Server compiles never emit CSS imports—SSR output has nowhere to load a stylesheet from. Under the runtime `Bun.plugin()` loader, which supports no CSS loader at all, external mode degrades to `'none'` automatically.

With HMR on (the dev server, or `hmr: true`), client components in `'external'` mode get one extra, empty rule appended to their `<style>` block: `.svelte-xyz{}`, which is harmless in the stylesheet. Svelte only adds a component's scoping class to elements that some selector can match, so without it, writing a selector for an element that had no styles changes the component's JavaScript as well as its CSS. With it, every element already carries the class, and an edit confined to the `<style>` block leaves the compiled JavaScript identical. Nothing changes for production builds, server compiles, or the other CSS modes.

In `'injected'` mode the compiled JS delivers its own styles—appended to the document at runtime on the client, and collected into `render()`'s `head` during SSR. This makes `'injected'` the right choice for SSR-only deployments that never ship a client stylesheet.

In `'none'` mode components compile with scoped class names but the CSS is discarded entirely—for component libraries whose stylesheets are built and shipped out of band (per-component CSS sidecars, a design-system cascade), where an auto-emitted stylesheet would duplicate rules.

`css` also accepts a function, called once per component with `{ path, filename, side }` and returning a mode—for example, injecting styles for playground files and discarding them for everything else:

```ts
sveltePlugin({
  css: ({ path }) => (path.includes('/playground/') ? 'injected' : 'none'),
});
```

An invalid result throws an error naming the file. The runtime `Bun.plugin()` degradation applies to function results too: an `'external'` result there becomes `'none'`.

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

That condition applies to whichever build passes it—typically the client build only, since a server build usually wants the library's prebuilt `node` output rather than its raw source. When a dependency ships both—a `svelte` condition pointing at source and a `node` condition pointing at a prebuilt server bundle—the client compiles the library from source while the server imports the already-compiled bundle: two different inputs for the same component. Without scoped styles that's harmless. With them, it is exactly the mismatch [`compileFilename`](#compilefilename-and-rootdir) exists to fix: the prebuilt server bundle already has its class hashes baked in from whatever filename compiled it, and `compileFilename` on your client build is the only side you can still adjust—rewrite the client's filename to match the one the prebuilt bundle was compiled with, and the two agree.

### Compiling inside your own `onLoad`

When the options above are not enough—you want to wrap compilation in logic of your own—build your plugin on `createSvelteCompiler` instead of reaching into the plugin's internals. It takes the same options as `sveltePlugin` and the `PluginBuilder` you are registering on, and returns the functions the plugin itself uses:

```ts
import { createSvelteCompiler, runeModuleFilter } from '@lostgradient/bun-plugin-svelte';

const plugin: Bun.BunPlugin = {
  name: 'my-svelte',
  setup(builder) {
    const svelte = createSvelteCompiler({ generate: 'client', css: 'external' }, builder);

    builder.onLoad({ filter: /\.svelte$/ }, async (args) => {
      // Your own logic first, then the plugin's compile with its exact semantics.
      return svelte.compileComponent(args);
    });
    builder.onLoad({ filter: runeModuleFilter }, (args) => svelte.compileModule(args));

    // Serves the virtual stylesheets that 'external' CSS imports.
    svelte.registerVirtualCss(builder);
  },
};

await Bun.build({
  entrypoints: ['./src/main.ts'],
  outdir: './dist',
  target: 'browser',
  plugins: [plugin],
});
```

- `createSvelteCompiler(options, builder)` validates `options` (a `TypeError` for an invalid one) and reads `builder.config`: its `target` helps pick the side, and a missing `config`—the runtime `Bun.plugin()` loader—degrades `'external'` CSS to `'none'`, exactly as `sveltePlugin` does.
- Errors from your `preprocess`, `transform`, and `css` functions are wrapped as `<path>: <hook> hook failed: <message>` (original error as `cause`), whatever they throw; Svelte's own compile errors pass through unwrapped with their positions. A `css` function returning an invalid mode throws a `TypeError` naming the file.
- `compileComponent(request)` and `compileModule(request)` take `{ path, source?, side?, hmr? }`. Bun's `OnLoadArgs` satisfies that, dev-server hints included; pass `source` to compile text you already have instead of reading `path`. They return `{ contents, loader: 'js' }` for `onLoad` to return, run `preprocess` and `transform`, and throw the same errors the plugin does.
- `registerVirtualCss(builder)` registers the `onResolve` and `onLoad` that serve external CSS. Call it once; skip it only when you never use `'external'` mode.
- `runeModuleFilter` is the regular expression the plugin uses to recognize rune modules.

Because `compileComponent` accepts `source`, wrapping it is enough to change what gets compiled or returned, without a fake builder or any hand-rolled registration.

### TypeScript and `.svelte` imports

Svelte ships an ambient `declare module '*.svelte'` in its own types, so `import Application from './application.svelte'` type-checks as long as `svelte`'s types are part of your program (importing anything from `svelte` in the same project is enough). For precise per-component prop types, use `svelte-check`, which understands component internals.

Use `import type` for imports that are only types. In a component's `<script lang="ts">`, Svelte strips TypeScript itself and keeps a plain `import { Shape } from './types'` even when `Shape` is only an interface, so the bundler then fails with `No matching export` (or `SyntaxError: Export named 'Shape' not found` at runtime). Write `import type { Shape } from './types'` (or `import { type Shape }`) instead; this is Svelte's documented contract, and the plugin does not change component output. Rune modules (`.svelte.ts`) are more forgiving: the plugin trims imports that are only used as types there.

Errors and warnings in a `.svelte.ts` rune module report the line and column of your original source, even when type-only declarations or comments precede them.

## Not supported

- **Svelte's preprocessor pipeline** (`svelte-preprocess`, `vitePreprocess`, Svelte's `preprocess()` markup/style/script groups): Svelte 5 handles TypeScript natively. For anything else, the [`preprocess` hook](#hooks-preprocess-and-transform) runs your own function on the whole source, so you can call a preprocessor from it yourself.
- **Svelte 4 and earlier.**
- **Source maps** for compiled components: Bun's plugin API has no channel for layered source maps from `onLoad` results yet.
- The dev-server contract (`side`/`hmr` hints on load arguments) is not part of Bun's typed API; it is covered by unit tests against hand-built arguments and verified manually against the real dev server.

## License

MIT
