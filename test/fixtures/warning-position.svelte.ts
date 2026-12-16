// Fixture: type-only syntax before the diagnostic moves its transpiled position.
// Bun.Transpiler drops comments, blank lines and declarations.
// The diagnostic below is still reported at its original position.

interface Shape {
  sides: number;
  label: string;
}

type Identifier = string | number;

let count: number = $state(0);
console.log(count as number);
export const shape: Shape = { sides: 1, label: 'x' };
export const id: Identifier = 1;
