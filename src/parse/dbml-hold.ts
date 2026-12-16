// @dbml/core 13.1.0 bundles Monaco's platform module, which on load adds a global
// `message` listener for an async-work scheduler. The bundle discards that scheduler
// (nothing can ever post to it), but in Bun the listener alone keeps the process
// alive forever. This module is imported just before @dbml/core: it records the
// listeners added while @dbml/core loads, and `releaseHeld` (called right after)
// removes them and puts addEventListener back.

type Add = typeof globalThis.addEventListener;
const add: Add = globalThis.addEventListener;
const held: Parameters<Add>[1][] = [];

globalThis.addEventListener = function (this: unknown, type: string, listener: Parameters<Add>[1], options?: Parameters<Add>[2]) {
  if (type === 'message' && listener) held.push(listener);
  return add.call(this, type, listener, options);
} as Add;

export function releaseHeld(): void {
  globalThis.addEventListener = add;
  for (const l of held.splice(0)) globalThis.removeEventListener('message', l);
}
