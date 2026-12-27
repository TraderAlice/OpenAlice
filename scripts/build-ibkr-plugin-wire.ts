/**
 * Pre-bundles `@traderalice/ibkr` + `decimal.js` into `default/brokers/ibkr/vendor/ibkr-wire.mjs`
 * so the built-in IBKR TWS broker plugin runs out-of-the-box in packaged Electron and
 * Bun standalone CLI releases without requiring an external `node_modules` directory.
 */

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'tsup'

const repoRoot = resolve(import.meta.dirname, '..')
const vendorDir = resolve(repoRoot, 'default/brokers/ibkr/vendor')
const entryFile = resolve(vendorDir, '_entry.ts')

await rm(vendorDir, { recursive: true, force: true })
await mkdir(vendorDir, { recursive: true })

await writeFile(
  entryFile,
  `export * from '@traderalice/ibkr'\nexport { default as Decimal } from 'decimal.js'\n`,
  'utf8',
)

try {
  await build({
    entry: { 'ibkr-wire': entryFile },
    outDir: vendorDir,
    format: ['esm'],
    outExtension: () => ({ js: '.mjs' }),
    platform: 'node',
    target: 'node22',
    bundle: true,
    noExternal: [/.*/],
    splitting: false,
    sourcemap: false,
    clean: false,
    silent: true,
    esbuildOptions(options) {
      options.conditions = ['openalice-source', ...(options.conditions ?? [])]
    },
  })
} finally {
  await rm(entryFile, { force: true })
}

console.log('[ibkr-wire] bundled default/brokers/ibkr/vendor/ibkr-wire.mjs')
