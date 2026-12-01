// Utility helpers
const PATTERN = /^[a-z]+$/i;

export function isWord(value) {
  return typeof value === "string" && PATTERN.test(value);
}

export const sum = (...numbers) => numbers.reduce((a, b) => a + b, 0);

console.log(isWord("hello"), sum(1, 2, 3), null, undefined, true);
