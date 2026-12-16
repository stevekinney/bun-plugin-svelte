import { parse } from 'svelte/compiler';

import { isRecord } from './errors.js';

/**
 * Svelte's own TypeScript-aware parser only accepts TypeScript inside a
 * component `<script lang="ts">` block, so a rune module is parsed wrapped in
 * one and every offset is shifted back by the prefix length.
 */
const SCRIPT_PREFIX = '<script lang="ts">';
const SCRIPT_SUFFIX = '</script>';

/** A parsed ESTree node as the TypeScript-aware parser emits it. */
type AstNode = { type: string; start: number; end: number; [key: string]: unknown };

/** Thrown internally when the source holds anything outside the erasure allowlist. */
class Decline extends Error {}

function decline(reason: string): never {
  throw new Decline(reason);
}

function isAstNode(value: unknown): value is AstNode {
  return (
    isRecord(value) &&
    typeof value['type'] === 'string' &&
    typeof value['start'] === 'number' &&
    typeof value['end'] === 'number'
  );
}

/** Nodes erased in full: they are type-only syntax with no runtime meaning. */
const ERASED_NODE_TYPES = new Set([
  'TSTypeAnnotation',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSDeclareFunction',
]);

/** Modifier keywords that may precede a class member's key and carry no runtime meaning. */
const MEMBER_MODIFIERS = ['accessibility', 'readonly', 'override'] as const;

const LINE_TERMINATORS = new Set(['\n', '\r', ' ', ' ']);

/** Collects erasure ranges against one source text. */
class Eraser {
  readonly ranges: [number, number][] = [];

  constructor(private readonly source: string) {}

  /** Offset of a node boundary within the original source. */
  private static offset(position: number): number {
    return position - SCRIPT_PREFIX.length;
  }

  erase(start: number, end: number): void {
    this.ranges.push([start, end]);
  }

  eraseNode(node: AstNode): void {
    this.erase(Eraser.offset(node.start), Eraser.offset(node.end));
  }

  /** Erase a list entry together with its trailing comma so no stray comma is left behind. */
  eraseListEntry(node: AstNode): void {
    const start = Eraser.offset(node.start);
    let end = Eraser.offset(node.end);
    let cursor = end;
    while (/\s/.test(this.source[cursor] ?? '')) cursor += 1;
    if (this.source[cursor] === ',') end = cursor + 1;
    this.erase(start, end);
  }

  /** Erase `as T` / `satisfies T`, keeping any closing parenthesis of the expression. */
  eraseTypeOperator(node: AstNode): void {
    const annotation = node['typeAnnotation'];
    /* Both wrappers always carry a type node. */
    if (!isAstNode(annotation)) decline('missing type');
    const keywordEnd = this.skipWhitespaceBackwards(Eraser.offset(annotation.start));
    const keyword = node.type === 'TSAsExpression' ? 'as' : 'satisfies';
    const keywordStart = keywordEnd - keyword.length;
    if (this.source.slice(keywordStart, keywordEnd) !== keyword) decline('unexpected operator');
    this.erase(keywordStart, Eraser.offset(node.end));
  }

  /** Erase only the trailing `!` of a non-null assertion. */
  eraseNonNull(node: AstNode): void {
    const bang = Eraser.offset(node.end) - 1;
    if (this.source[bang] !== '!') decline('unexpected non-null assertion');
    this.erase(bang, bang + 1);
  }

  /** Erase the `?` of an optional identifier (a parameter such as `x?: number`). */
  eraseOptionalIdentifier(node: AstNode): void {
    const name = node['name'];
    const question = Eraser.offset(node.start) + (typeof name === 'string' ? name.length : -1);
    if (this.source[question] !== '?') decline('unexpected optional marker');
    this.erase(question, question + 1);
  }

  /** Erase the `?` after an optional class property's key. */
  eraseOptionalProperty(node: AstNode): void {
    const key = node['key'];
    if (node['computed'] === true || !isAstNode(key)) decline('optional member');
    const question = Eraser.offset(key.end);
    if (this.source[question] !== '?') decline('unexpected optional marker');
    this.erase(question, question + 1);
  }

  /** Erase `abstract` from a class declaration. */
  eraseClassKeyword(node: AstNode, keyword: string): void {
    const id = node['id'];
    const limit = isAstNode(id) ? Eraser.offset(id.start) : Eraser.offset(node.end);
    this.eraseKeywordIn(Eraser.offset(node.start), limit, keyword);
  }

  /** Erase `implements A, B` from a class heading. */
  eraseImplements(entries: unknown[]): void {
    const first = entries[0];
    const last = entries[entries.length - 1];
    if (!isAstNode(first) || !isAstNode(last)) decline('unexpected implements clause');
    const keywordEnd = this.skipWhitespaceBackwards(Eraser.offset(first.start));
    const keywordStart = keywordEnd - 'implements'.length;
    if (this.source.slice(keywordStart, keywordEnd) !== 'implements') {
      decline('unexpected implements clause');
    }
    this.erase(keywordStart, Eraser.offset(last.end));
  }

  /** Erase accessibility, `readonly` and `override` modifiers ahead of a class member's key. */
  eraseMemberModifiers(node: AstNode): void {
    const key = node['key'];
    if (!isAstNode(key)) decline('unexpected class member');
    const start = Eraser.offset(node.start);
    const gapEnd = Eraser.offset(key.start);
    const gap = this.source.slice(start, gapEnd);
    // A comment or decorator between modifiers could hide or fake a keyword.
    if (/[/@]/.test(gap)) decline('unexpected syntax before class member key');

    for (const modifier of MEMBER_MODIFIERS) {
      const value = node[modifier];
      if (value === undefined || value === false) continue;
      const keyword = modifier === 'accessibility' ? value : modifier;
      if (typeof keyword !== 'string') decline('unexpected modifier');
      this.eraseKeywordIn(start, gapEnd, keyword);
    }
  }

  private eraseKeywordIn(start: number, limit: number, keyword: string): void {
    const match = new RegExp(`(?<![\\w$])${keyword}(?![\\w$])`).exec(
      this.source.slice(start, limit),
    );
    if (match === null) decline(`missing ${keyword} keyword`);
    this.erase(start + match.index, start + match.index + keyword.length);
  }

  private skipWhitespaceBackwards(position: number): number {
    let cursor = position;
    while (cursor > 0 && /\s/.test(this.source[cursor - 1] ?? '')) cursor -= 1;
    return cursor;
  }
}

/** Whether a declaration is type-only and so removable as a whole statement. */
function isErasableDeclaration(node: AstNode): boolean {
  return node['declare'] === true || ERASED_NODE_TYPES.has(node.type);
}

function visitChildren(node: AstNode, eraser: Eraser): void {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const entry of value) if (isAstNode(entry)) visit(entry, eraser);
    } else if (isAstNode(value)) {
      visit(value, eraser);
    }
  }
}

/**
 * Per-node-type erasure. A handler returns `true` when it fully dealt with the
 * node, children included, and `false` to let the generic walk descend.
 */
type NodeHandler = (node: AstNode, eraser: Eraser) => boolean;

/** `import type …`, `export type …`, and exports of type-only declarations go whole. */
const handleModuleStatement: NodeHandler = (node, eraser) => {
  const declaration = node['declaration'];
  const typeOnly =
    node['importKind'] === 'type' ||
    node['exportKind'] === 'type' ||
    (isAstNode(declaration) && isErasableDeclaration(declaration));
  if (typeOnly) eraser.eraseNode(node);
  return typeOnly;
};

/** `import { type A }` and `export { type A }`. */
const handleSpecifier: NodeHandler = (node, eraser) => {
  const typeOnly = node['importKind'] === 'type' || node['exportKind'] === 'type';
  if (typeOnly) eraser.eraseListEntry(node);
  return typeOnly;
};

/** `expr as T` and `expr satisfies T`: erase the operator and type, then walk the expression. */
const handleTypeOperator: NodeHandler = (node, eraser) => {
  eraser.eraseTypeOperator(node);
  visitChildren({ ...node, typeAnnotation: undefined }, eraser);
  return true;
};

const handleNonNull: NodeHandler = (node, eraser) => {
  eraser.eraseNonNull(node);
  visitChildren(node, eraser);
  return true;
};

const handleIdentifier: NodeHandler = (node, eraser) => {
  if (node['name'] === 'this') decline('this parameter');
  if (node['optional'] === true) eraser.eraseOptionalIdentifier(node);
  visitChildren(node, eraser);
  return true;
};

const handleClass: NodeHandler = (node, eraser) => {
  if (node['abstract'] === true) eraser.eraseClassKeyword(node, 'abstract');
  const implemented = node['implements'];
  if (!Array.isArray(implemented) || implemented.length === 0) return false;
  eraser.eraseImplements(implemented);
  visitChildren({ ...node, implements: undefined }, eraser);
  return true;
};

const handleClassMember: NodeHandler = (node, eraser) => {
  if (node['definite'] === true) decline('definite assignment assertion');
  if (node['abstract'] === true) decline('abstract member');
  eraser.eraseMemberModifiers(node);
  if (node['optional'] === true) {
    if (node.type === 'MethodDefinition') decline('optional method');
    eraser.eraseOptionalProperty(node);
  }
  visitChildren(node, eraser);
  return true;
};

const NODE_HANDLERS: Record<string, NodeHandler> = {
  ImportDeclaration: handleModuleStatement,
  ExportNamedDeclaration: handleModuleStatement,
  ExportAllDeclaration: handleModuleStatement,
  ExportDefaultDeclaration: handleModuleStatement,
  ImportSpecifier: handleSpecifier,
  ExportSpecifier: handleSpecifier,
  TSAsExpression: handleTypeOperator,
  TSSatisfiesExpression: handleTypeOperator,
  TSNonNullExpression: handleNonNull,
  Identifier: handleIdentifier,
  ClassDeclaration: handleClass,
  ClassExpression: handleClass,
  PropertyDefinition: handleClassMember,
  MethodDefinition: handleClassMember,
};

function visit(node: AstNode, eraser: Eraser): void {
  const decorators = node['decorators'];
  if (Array.isArray(decorators) && decorators.length > 0) decline('decorators');

  // `declare` statements and members, and type-only declarations: removed whole.
  if (isErasableDeclaration(node)) {
    eraser.eraseNode(node);
    return;
  }

  if (NODE_HANDLERS[node.type]?.(node, eraser)) return;

  // Every other TypeScript-only node (enums, namespaces, parameter
  // properties, import-equals, abstract members, assertions) is unsupported.
  if (node.type.startsWith('TS')) decline(`unsupported TypeScript syntax: ${node.type}`);
  if (node['definite'] === true) decline('definite assignment assertion');

  visitChildren(node, eraser);
}

/**
 * Overwrite the type-only syntax in a TypeScript rune module with spaces,
 * keeping every line terminator, so the result is JavaScript whose offsets,
 * lines and columns all match the original source. The copy exists only to
 * recover exact diagnostic positions from the Svelte compiler; it is never
 * emitted.
 *
 * Erasure is per construct and allowlisted, and erases only the type part of
 * each construct. Anything outside the allowlist (enums, namespaces with
 * values, parameter properties, decorators, `import x = require()`, a literal
 * `</script>` in the source, or anything unrecognised) makes this return
 * `undefined` so the caller keeps its existing positions.
 */
export function blankTypeSyntax(source: string): string | undefined {
  if (/<\/script/i.test(source)) return undefined;

  try {
    const root = parse(`${SCRIPT_PREFIX}${source}${SCRIPT_SUFFIX}`, { modern: true });
    const program: unknown = root.instance?.content;
    if (!isAstNode(program)) return undefined;

    const eraser = new Eraser(source);
    visitChildren(program, eraser);

    // Erase by UTF-16 offset, matching the parser's offsets.
    const units = source.split('');
    for (const [start, end] of eraser.ranges) {
      for (let index = start; index < end; index += 1) {
        if (!LINE_TERMINATORS.has(units[index] ?? '')) units[index] = ' ';
      }
    }
    return units.join('');
  } catch {
    // A declined construct and a parse failure both mean "keep today's positions".
    return undefined;
  }
}
