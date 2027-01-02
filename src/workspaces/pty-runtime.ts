import { ptyBackend as defaultPtyBackend } from '#openalice/pty-backend';
import { createBunPtyBackend, type BunPtyRuntime } from './pty-bun.js';

import type { PtyBackend } from './pty-types.js';

let cachedDynamicBunBackend: PtyBackend | null = null;

/**
 * Selected at bundle time for single-runtime builds, or dynamically when a
 * universal Fast-Lane hot bundle runs inside the standalone Bun CLI binary.
 */
export function loadPtyBackend(): PtyBackend {
  const bun = (globalThis as { Bun?: BunPtyRuntime }).Bun;
  if (bun && defaultPtyBackend.name !== 'bun-native') {
    cachedDynamicBunBackend ??= createBunPtyBackend(bun);
    return cachedDynamicBunBackend;
  }
  return defaultPtyBackend;
}
