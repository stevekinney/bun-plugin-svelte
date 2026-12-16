const value: number = $derived(await Promise.resolve(1));

export const read = (): number => value;
