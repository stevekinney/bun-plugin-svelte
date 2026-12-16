import { expect } from 'bun:test';

import { createSvelteCompiler, type CompilerHost, type SvelteOptions } from '../src/index.js';

export const fixturesDirectory = new URL('./fixtures/', import.meta.url).pathname;

export function fixture(name: string): string {
  return `${fixturesDirectory}${name}`;
}

export const buildHost: CompilerHost = { config: { target: 'browser' } };
export const runtimeHost: CompilerHost = {};

/** A compiler with test-friendly defaults: client side, production mode. */
export function compiler(options: SvelteOptions = {}, host: CompilerHost = buildHost) {
  return createSvelteCompiler({ dev: false, generate: 'client', ...options }, host);
}

/** Await a promise that must reject and return the message it rejected with. */
export async function rejectionMessage(promise: Promise<unknown>): Promise<string> {
  const [result] = await Promise.allSettled([promise]);
  expect(result.status).toBe('rejected');
  return String((result as PromiseRejectedResult).reason);
}
