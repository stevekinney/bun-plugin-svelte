import { compile, parse, type Warning } from 'svelte/compiler';

import { isRecord } from './errors.js';
import type { GenerationSide, SvelteOptions } from './options.js';

/**
 * Everything the Svelte compiler needs to compile one component, restricted to
 * values that survive `structuredClone` so the same job can run on this thread
 * or in a worker. Plugin-level functions (`warningFilter`, `transform`, ...)
 * are deliberately absent: they run on the main thread around the compile.
 */
export type ComponentCompileJob = {
  source: string;
  side: GenerationSide;
  dev: boolean;
  hmr: boolean;
  /** Append the empty universal rule that makes every element carry its scoping class. See {@link withScopeSelector}. */
  scopeEveryElement: boolean;
  /** `'injected'` keeps styles in the JavaScript; anything else extracts them. */
  css: 'injected' | 'external';
  filename: string;
  compilerOptions: SvelteOptions['compilerOptions'];
};

/** A thrown value, flattened to plain data so it crosses a worker boundary intact. */
export type SerializedError = {
  name: string;
  message: string;
  stack?: string | undefined;
  /** Own enumerable fields of Svelte's `CompileError` (`code`, `start`, `end`, `position`, `frame`, `filename`). */
  fields: Record<string, unknown>;
};

/** What compiling one component produced, as plain data. */
export type ComponentCompileOutcome =
  | {
      ok: true;
      code: string;
      /** Extracted stylesheet, or `null` when the component has none. */
      css: string | null;
      warnings: Warning[];
    }
  | { ok: false; error: SerializedError };

/**
 * Give a warning's plain fields back the methods a clone drops: `toString` and
 * `toJSON`, copied from the compiler's own `CompileDiagnostic`, so a
 * `warningFilter` can still call `String(warning)` or `JSON.stringify(warning)`.
 * Applied on the main thread to every compile, in-process or not, so a filter
 * receives the same kind of object either way.
 */
export function restoreWarning(plain: Warning): Warning {
  const warning: Warning = { ...plain };

  Object.defineProperties(warning, {
    toString: {
      value(this: Warning): string {
        let out = `${this.code}: ${this.message}`;
        if (this.filename) {
          out += `\n${this.filename}`;
          if (this.start) out += `:${this.start.line}:${this.start.column}`;
        }
        if (this.frame) out += `\n${this.frame}`;
        return out;
      },
    },
    toJSON: {
      value(this: Warning) {
        const { code, message, filename, start, end, position, frame } = this;
        return { code, message, filename, start, end, position, frame };
      },
    },
  });

  return warning;
}

/** Flatten a thrown value into plain data. */
export function serializeError(error: unknown): SerializedError {
  if (!isRecord(error)) {
    return { name: 'Error', message: String(error), fields: {} };
  }

  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(error)) {
    if (key !== 'name' && key !== 'message' && key !== 'stack') fields[key] = value;
  }

  return {
    name: typeof error['name'] === 'string' ? error['name'] : 'Error',
    message: typeof error['message'] === 'string' ? error['message'] : 'Unknown error',
    stack: typeof error['stack'] === 'string' ? error['stack'] : undefined,
    fields,
  };
}

/**
 * Rebuild the error {@link serializeError} flattened. Svelte's `CompileError`
 * comes back as a plain object carrying the same fields, which is what
 * `mapCompileError` recognizes by shape.
 */
export function deserializeError(serialized: SerializedError): unknown {
  const { name, message, stack, fields } = serialized;
  if (name === 'CompileError') return { name, message, ...fields };

  const error = new Error(message);
  error.name = name;
  if (stack !== undefined) error.stack = stack;
  return Object.assign(error, fields);
}

/**
 * Append an empty universal rule (` *{}`) to the end of the component's
 * `<style>` block, on the line of its closing tag so no line number moves.
 * The block is located with Svelte's parser rather than by searching for
 * `</style>`, which a script string could contain. A component with no style
 * block, or one the parser rejects (the compiler reports that properly), comes
 * back unchanged.
 */
export function withScopeSelector(source: string): string {
  let end: unknown;
  try {
    end = parse(source, { modern: true }).css?.content.end;
  } catch {
    return source;
  }

  return typeof end === 'number' ? `${source.slice(0, end)} *{}${source.slice(end)}` : source;
}

/**
 * Compile one component and return plain data, never throwing. This is the
 * single compile path: the main thread runs it for small builds, and the
 * worker shell runs it for the rest, so both produce identical output.
 */
export function runComponentCompile(job: ComponentCompileJob): ComponentCompileOutcome {
  try {
    const result = compile(job.scopeEveryElement ? withScopeSelector(job.source) : job.source, {
      ...job.compilerOptions,
      filename: job.filename,
      generate: job.side,
      css: job.css,
      dev: job.dev,
      hmr: job.hmr,
    });

    return {
      ok: true,
      code: result.js.code,
      css: result.css === null ? null : result.css.code,
      // Flattened to own fields: that is all a clone carries, so a
      // `warningFilter` sees the same object whichever thread compiled.
      warnings: result.warnings.map((warning) => ({ ...warning })),
    };
  } catch (error) {
    return { ok: false, error: serializeError(error) };
  }
}
