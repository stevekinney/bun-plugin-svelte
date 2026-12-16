import './bare-side-effect';
import { Shape } from './types';
import { registry } from './types';
import { used } from './used-value';

export function createStore(shape: Shape) {
  let sides: number = $state(shape.sides);
  registry.push(used);
  return {
    get sides(): number {
      return sides;
    },
  };
}
