import { $ } from 'bun';
import pkg from '../package.json' with { type: 'json' };

// The compile worker is a second entrypoint, not an import: the plugin starts
// it with `new Worker(new URL('./compile-worker.js', import.meta.url))`, which
// the bundler leaves alone, so it needs its own file next to `index.js`.
const entrypoints = ['./src/index.ts', './src/compile-worker.ts'];
const external = Array.from(
  new Set([
    ...Object.keys(
      (pkg as Record<string, unknown> & { dependencies?: Record<string, string> }).dependencies ??
        {},
    ),
    ...Object.keys(
      (pkg as Record<string, unknown> & { peerDependencies?: Record<string, string> })
        .peerDependencies ?? {},
    ),
    ...Object.keys(
      (pkg as Record<string, unknown> & { optionalDependencies?: Record<string, string> })
        .optionalDependencies ?? {},
    ),
  ]),
);

await $`rm -rf dist`;

// The plugin is inherently Bun-only (Bun.Transpiler, Bun.file, BunPlugin), so
// there is no Node build — one Bun-target bundle per entrypoint is the whole
// output.
await Bun.build({
  entrypoints,
  outdir: './dist',
  target: 'bun',
  format: 'esm',
  naming: '[dir]/[name].js',
  sourcemap: 'linked',
  minify: false,
  external,
});

await $`bun run tsc --declaration --emitDeclarationOnly --project tsconfig.build.json`;

console.log('Build complete.');
