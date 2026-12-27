import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ALICE_HARNESS_CONFIG_PATH, readAliceHarnessConfig } from './alice-harness-policy.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('readAliceHarnessConfig', () => {
  it('tolerates a leading UTF-8 BOM in .alice/alice-harness-config.json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'alice-harness-bom-'))
    dirs.push(dir)
    const configPath = join(dir, ALICE_HARNESS_CONFIG_PATH)
    await mkdir(join(dir, '.alice'), { recursive: true })
    await writeFile(
      configPath,
      '\uFEFF' + JSON.stringify({ schemaVersion: 1, cli: { alice: { enabled: false } } }),
      'utf8',
    )

    const config = await readAliceHarnessConfig(dir)
    expect(config.cli.alice?.enabled).toBe(false)
  })
})
