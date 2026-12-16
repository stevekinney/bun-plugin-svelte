// Fixture: type-only syntax before the diagnostic moves its transpiled position.
// Bun.Transpiler drops comments, blank lines and declarations.
// The diagnostic below is still reported at its original position.

interface Shape {
  sides: number;
  label: string;
}

type Identifier = string | number;

// Svelte rejects this rune name, reported at line 13, column 22.
export const broken = $state.bogus(0);
