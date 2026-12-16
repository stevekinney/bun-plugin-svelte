import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Bun starts every `onLoad` together, so this many components put this many
 * compiles in flight at once, comfortably over the worker threshold.
 */
export const componentCount = 64;

const sections = Array.from(
  { length: 30 },
  (_, index) =>
    `<section class="s${index}">{#if n}<p>{n} ${index}</p>{:else}<span>none</span>{/if}</section>`,
).join('\n');

/** Write `componentCount` components, each big enough that a compile lets the others pile up behind it. */
export async function writeComponents(directory: string): Promise<string[]> {
  const names = Array.from({ length: componentCount }, (_, index) => `c${index}`);
  for (const [index, name] of names.entries()) {
    await writeFile(
      join(directory, `${name}.svelte`),
      `<script>let n = $state(${index});</script>\n<button onclick={() => n++}>{n}</button>\n${sections}\n<style>button { color: red; } .s1 p { margin: 0; }</style>\n`,
    );
  }
  return names;
}
