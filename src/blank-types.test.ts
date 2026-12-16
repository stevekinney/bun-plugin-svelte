import { describe, expect, it } from 'bun:test';

import { blankTypeSyntax } from './blank-types.js';

/**
 * The blanked copy must be the source with some characters replaced by
 * spaces: same length, same line terminators, and every character that
 * survives sits at its original offset.
 */
function blank(source: string): string {
  const blanked = blankTypeSyntax(source);
  expect(blanked).toBeDefined();
  expectSameShape(source, blanked!);
  // The blanked copy must be plain JavaScript, not merely the right shape.
  expect(() => new Bun.Transpiler({ loader: 'js' }).transformSync(blanked!)).not.toThrow();
  return blanked!;
}

function expectSameShape(source: string, blanked: string): void {
  expect(blanked.length).toBe(source.length);
  for (let index = 0; index < source.length; index += 1) {
    const original = source[index]!;
    const replacement = blanked[index]!;
    if (replacement !== original) {
      expect(replacement).toBe(' ');
      expect(['\n', '\r', '\u2028', '\u2029']).not.toContain(original);
    }
  }
}

describe('blankTypeSyntax', () => {
  it('keeps the runtime code of an as-expression', () => {
    const blanked = blank('export const text = String(1 as number);');

    expect(blanked).toStartWith('export const text = String(1');
    expect(blanked).toEndWith(');');
    expect(blanked).not.toContain('number');
  });

  it('keeps the closing parenthesis of a parenthesised as-expression', () => {
    const blanked = blank('const value = (first + second) as number;');

    expect(blanked).toStartWith('const value = (first + second)');
    expect(blanked).not.toContain('number');
  });

  it('erases satisfies and as const', () => {
    const blanked = blank('const a = { x: 1 } satisfies Shape;\nconst b = [1, 2] as const;');

    expect(blanked).toContain('const a = { x: 1 }');
    expect(blanked).toContain('const b = [1, 2]');
    expect(blanked).not.toContain('satisfies');
    expect(blanked).not.toContain('const;');
    expect(blanked.split('\n').length).toBe(2);
  });

  it('erases only the bang of a non-null assertion', () => {
    const blanked = blank('const value = map.get("x")!;\nconst nested = map.get("y")!.length;');

    expect(blanked).toContain('map.get("x") ;');
    expect(blanked).toContain('map.get("y") .length;');
  });

  it('erases whole import type and export type declarations', () => {
    const source = [
      'import type { A } from "./a";',
      'import type Default from "./b";',
      'export type { A } from "./a";',
      'export type * from "./a";',
      'export const kept = 1;',
    ].join('\n');
    const blanked = blank(source);
    const lines = blanked.split('\n');

    expect(lines.slice(0, 4).every((line) => line.trim() === '')).toBe(true);
    expect(lines[4]).toBe('export const kept = 1;');
  });

  it('erases type specifiers together with their comma', () => {
    const blanked = blank(
      'import { type A, b, type C } from "./x";\nconst e = 1;\nexport { type D, e, type F as G };',
    );

    expect(blanked).toContain('b,');
    expect(blanked).toContain('e,');
    expect(blanked).not.toContain('type');
    expect(blanked.replace(/\s+/g, ' ')).toMatch(
      /^import \{ b, \} from "\.\/x"; const e = 1; export \{ e, \};$/,
    );
  });

  it('erases type annotations, return types, type parameters and type arguments', () => {
    const blanked = blank(
      [
        'const items: Array<number> = new Map<string, number>().size ? [] : [];',
        'function identity<T>(value: T): T { return value; }',
        'const arrow = <U,>(value: U): U => value;',
        'const call = identity<number>(1);',
      ].join('\n'),
    );

    expect(blanked).toContain('const items');
    expect(blanked).toContain('new Map');
    expect(blanked).toContain('function identity');
    expect(blanked).toContain('(value');
    expect(blanked).toContain('{ return value; }');
    expect(blanked).toContain('identity');
    expect(blanked).not.toMatch(/Array|number|string|<T>|<U/);
  });

  it('erases the question mark of optional parameters', () => {
    const blanked = blank('function f(x?: number, y?) { return [x, y]; }');

    expect(blanked).toStartWith('function f(x');
    expect(blanked).not.toContain('?');
    expect(blanked).toContain('return [x, y];');
  });

  it('erases interfaces, type aliases and their exported forms whole', () => {
    const source = [
      'interface A { x: number }',
      'export interface B { y: string }',
      'type C = string | number;',
      'export type D = C;',
      'export const kept = 1;',
    ].join('\n');
    const lines = blank(source).split('\n');

    expect(lines.slice(0, 4).every((line) => line.trim() === '')).toBe(true);
    expect(lines[4]).toBe('export const kept = 1;');
  });

  it('erases declare statements and overload signatures', () => {
    const source = [
      'declare const injected: string;',
      'declare function external(): void;',
      'export declare const exposed: number;',
      'function overload(a: string): string;',
      'function overload(a: number): number;',
      'function overload(a: any) { return a; }',
      'class Box { declare field: number; }',
    ].join('\n');
    const blanked = blank(source);

    expect(blanked).not.toContain('injected');
    expect(blanked).not.toContain('external');
    expect(blanked).not.toContain('exposed');
    expect(blanked).toContain('function overload(a');
    expect(blanked).toContain('{ return a; }');
    expect(blanked).not.toContain('field');
  });

  it('erases accessibility, readonly, override and optional property markers', () => {
    const blanked = blank(
      [
        'class Base { greet() {} }',
        'class Child extends Base {',
        '  private readonly secret = 1;',
        '  public static count: number = 0;',
        '  protected optionalField?: string;',
        '  override greet() {}',
        '  private hidden() {}',
        '}',
      ].join('\n'),
    );

    expect(blanked).not.toMatch(/private|public|protected|readonly|override|\?/);
    expect(blanked).toContain('secret = 1;');
    expect(blanked).toContain('static count');
    expect(blanked).toContain('greet() {}');
    expect(blanked).toContain('hidden() {}');
  });

  it('erases abstract classes, implements clauses and super type arguments', () => {
    const blanked = blank(
      'abstract class Shape<T> extends Base<T> implements First, Second<string> { size = 1; }',
    );

    expect(blanked).toStartWith('         class Shape');
    expect(blanked).not.toMatch(/implements|First|Second|<T>|abstract/);
    expect(blanked).toContain('{ size = 1; }');
    expect(blanked).toContain('extends Base');
  });

  it('erases accessibility on an exported abstract class', () => {
    const blanked = blank('export abstract class Shape { area = 0; }');

    expect(blanked).toBe('export          class Shape { area = 0; }');
  });

  it('erases a default-exported interface whole and keeps a default-exported class', () => {
    expect(blank('export default interface Shape { x: number }').trim()).toBe('');
    expect(blank('export default abstract class Shape {}')).toBe(
      'export default          class Shape {}',
    );
  });

  it('keeps JavaScript optional chaining and plain code untouched', () => {
    const source = 'const value = a?.b?.[0]?.(1) ?? 2;\nlet counter = $state(0);';

    expect(blank(source)).toBe(source);
  });

  it('keeps line terminators, including CRLF', () => {
    const source = 'const a: number = 1;\r\nconst b: string = "x";\r\n';
    const blanked = blank(source);

    expect(blanked.split('\r\n')).toHaveLength(3);
    expect(blanked).toStartWith('const a');
  });

  it('leaves type-looking text inside strings and comments alone', () => {
    const source =
      'const text = "a as number"; // x as number\nconst other = /* y!: z */ 1 as number;';
    const blanked = blank(source);

    expect(blanked).toContain('"a as number"');
    expect(blanked).toContain('// x as number');
    expect(blanked).toContain('/* y!: z */ 1');
  });

  it('keeps multi-byte characters at their original offsets', () => {
    const source = 'const emoji = "😀"; const n = 1 as number;';
    const blanked = blank(source);

    expect(blanked).toStartWith('const emoji = "😀"; const n = 1');
  });

  describe('declines anything outside the allowlist', () => {
    it.each([
      ['an enum', 'enum Color { Red }\nexport const x = Color.Red;'],
      ['a const enum', 'const enum Color { Red }'],
      ['a namespace with values', 'namespace Space { export const x = 1; }'],
      ['a parameter property', 'class A { constructor(private x: number) {} }'],
      ['a decorator', 'class A { @dec method() {} }'],
      ['an import-equals declaration', 'import fs = require("fs");'],
      ['an export assignment', 'export = something;'],
      ['an angle-bracket assertion', 'const a = <number>value;'],
      ['an abstract member', 'abstract class A { abstract run(): void; }'],
      ['an abstract property', 'abstract class A { abstract x: number }'],
      ['an optional method', 'class A { run?() {} }'],
      ['a definite assignment assertion', 'let value!: number;'],
      ['a definite class field', 'class A { field!: number }'],
      ['a this parameter', 'function f(this: Window) {}'],
      ['an optional destructured parameter', 'function f({ a }?: { a: number }) {}'],
      ['a comment before an implements list', 'class A implements /* c */ B {}'],
      ['a comment before a type operator', 'const a = 1 as /* c */ number;'],
      ['a comment before a modifier', 'class A { private /* c */ x = 1; }'],
      ['a literal closing script tag', 'const text = "</script>";'],
      ['a source that does not parse', 'const broken: = ;'],
    ])('declines %s', (_label, source) => {
      expect(blankTypeSyntax(source)).toBeUndefined();
    });
  });
});
