import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { atomicWriteFile } from './atomic-write.js'

const roots: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'openalice-atomic-write-'))
  roots.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('atomicWriteFile', () => {
  it('writes atomically via a unique temp file and leaves no temporary residue', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'nested', 'preferences.json')

    await atomicWriteFile(target, '{"ok":true}\n')

    expect(await readFile(target, 'utf8')).toBe('{"ok":true}\n')
    expect(await readdir(join(dir, 'nested'))).toEqual(['preferences.json'])
  })

  it('retries transient EPERM/EBUSY rename errors and succeeds', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'preferences.json')
    let attempts = 0

    await atomicWriteFile(target, '{"retried":true}\n', {
      renameImpl: async (oldPath, newPath) => {
        attempts += 1
        if (attempts <= 3) {
          const err = Object.assign(new Error('EPERM: operation not permitted, rename'), {
            code: attempts === 2 ? 'EBUSY' : 'EPERM',
          })
          throw err
        }
        await rename(oldPath, newPath)
      },
    })

    expect(attempts).toBe(4)
    expect(await readFile(target, 'utf8')).toBe('{"retried":true}\n')
    expect(await readdir(dir)).toEqual(['preferences.json'])
  })

  it('falls back to in-place write on win32 when rename remains locked and cleans up temp file', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'preferences.json')

    await atomicWriteFile(target, '{"winFallback":true}\n', {
      platform: 'win32',
      renameImpl: async () => {
        throw Object.assign(new Error('EPERM: permanently locked'), { code: 'EPERM' })
      },
    })

    expect(await readFile(target, 'utf8')).toBe('{"winFallback":true}\n')
    expect(await readdir(dir)).toEqual(['preferences.json'])
  })
})
