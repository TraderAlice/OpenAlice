import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  classifyOmpOrigin,
  formatOmpHttpError,
  formatOmpNetworkError,
  ManagedOmpManager,
  parseOmpVersionOutput,
  parseSha256Sums,
  resolveOmpExecutableSync,
  sanitizeDiagnosticUrl,
} from './managed-omp.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'managed-omp-spec-'))
  dirs.push(dir)
  return dir
}

describe('ManagedOmpManager & Tern-style omp resolution', () => {
  it('classifies external omp origins accurately and excludes nix and git checkouts from takeover offers', async () => {
    const home = await makeTempDir()
    const checkoutRoot = join(home, 'src', 'oh-my-pi')
    await mkdir(join(checkoutRoot, '.git'), { recursive: true })
    await mkdir(join(checkoutRoot, 'bin'), { recursive: true })
    const checkoutBin = join(checkoutRoot, 'bin', 'omp')
    await writeFile(checkoutBin, '#!/bin/sh\necho "omp 19.9.2"\n')
    await chmod(checkoutBin, 0o755)

    expect(classifyOmpOrigin('/opt/homebrew/Cellar/oh-my-pi/19.9.2/bin/omp', '/opt/homebrew/Cellar/oh-my-pi/19.9.2/bin/omp', home)).toBe('homebrew')
    expect(classifyOmpOrigin(join(home, '.bun/bin/omp'), join(home, '.bun/bin/omp'), home)).toBe('bun')
    expect(classifyOmpOrigin(join(home, '.omp/bin/omp'), join(home, '.omp/bin/omp'), home)).toBe('installer')
    expect(classifyOmpOrigin('/nix/store/abc-oh-my-pi/bin/omp', '/nix/store/abc-oh-my-pi/bin/omp', home)).toBe('nix')
    expect(classifyOmpOrigin(checkoutBin, checkoutBin, home)).toBe('checkout')
  })

  it('parses omp version output and SHA256SUMS.txt reliably', () => {
    expect(parseOmpVersionOutput('omp 19.9.2\n')).toBe('19.9.2')
    expect(parseOmpVersionOutput('oh-my-pi v19.10.0-beta.1')).toBe('19.10.0-beta.1')

    const sums = [
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  omp-darwin-x64',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *omp-darwin-arm64',
    ].join('\n')
    expect(parseSha256Sums(sums, 'omp-darwin-arm64')).toBe(
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    )
    expect(parseSha256Sums(sums, 'omp-linux-x64')).toBeNull()
  })

  it('offers one-time install when missing, verifies SHA-256, writes manager.json two folders above versions/<ver>, and atomically swaps bin/omp', async () => {
    const home = await makeTempDir()
    const rootDir = join(home, 'runtime', 'omp')
    const binaryPayload = Buffer.from('#!/bin/sh\necho "omp 19.9.2"\n', 'utf8')
    const expectedSha = createHash('sha256').update(binaryPayload).digest('hex')

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://manifest.test/omp.json') {
        return new Response(
          JSON.stringify({
            version: '19.9.2',
            assets: {
              'omp-darwin-arm64': {
                url: 'https://download.test/omp-darwin-arm64',
                sha256: expectedSha,
              },
            },
          }),
          { status: 200 },
        )
      }
      if (url === 'https://download.test/omp-darwin-arm64') {
        return new Response(binaryPayload, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })

    const manager = new ManagedOmpManager({
      rootDir,
      homeDir: home,
      platform: 'darwin',
      arch: 'arm64',
      env: {
        HOME: home,
        PATH: '/nonexistent',
        OPENALICE_OMP_MANIFEST_URL: 'https://manifest.test/omp.json',
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const initial = await manager.status()
    expect(initial.managed).toBe(false)
    expect(initial.offer).toEqual({ kind: 'install' })

    const installed = await manager.installOrUpdate()
    expect(installed.managed).toBe(true)
    expect(installed.activeVersion).toBe('19.9.2')
    expect(installed.offer).toBeNull()
    expect(installed.error).toBeNull()

    // Verify manager.json sits two folders above realpath(bin/omp) -> versions/19.9.2
    const activeBin = installed.activePath!
    expect(existsSync(activeBin)).toBe(true)
    const resolvedVersionFile = await realpath(activeBin)
    expect(resolvedVersionFile).toBe(await realpath(join(rootDir, 'versions', '19.9.2')))
    const managerJsonPath = join(resolvedVersionFile, '..', '..', 'manager.json')
    expect(JSON.parse(await readFile(managerJsonPath, 'utf8'))).toEqual({
      manager: 'openalice',
      name: 'OpenAlice',
    })

    // Sync resolver picks the managed binary ahead of PATH
    const resolvedSync = resolveOmpExecutableSync(
      { HOME: home, PATH: '/nonexistent' },
      { rootDir, homeDir: home, platform: 'darwin', strictPath: true },
    )
    expect(resolvedSync).toEqual({ path: activeBin, managed: true, origin: 'managed' })

    // Stopping management keeps offered=true so we don't re-nag the user
    const stopped = await manager.stopManaging()
    expect(stopped.managed).toBe(false)
    expect(stopped.offer).toBeNull()
  })

  it('rejects tampered downloads when SHA-256 does not match', async () => {
    const home = await makeTempDir()
    const rootDir = join(home, 'runtime', 'omp')
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://manifest.test/omp.json') {
        return new Response(
          JSON.stringify({
            version: '19.9.2',
            assets: {
              'omp-darwin-arm64': {
                url: 'https://download.test/tampered',
                sha256: '0'.repeat(64),
              },
            },
          }),
          { status: 200 },
        )
      }
      return new Response(Buffer.from('corrupted-binary'), { status: 200 })
    })

    const manager = new ManagedOmpManager({
      rootDir,
      homeDir: home,
      platform: 'darwin',
      arch: 'arm64',
      env: {
        HOME: home,
        PATH: '/nonexistent',
        OPENALICE_OMP_MANIFEST_URL: 'https://manifest.test/omp.json',
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const failed = await manager.installOrUpdate()
    expect(failed.managed).toBe(false)
    expect(failed.error).toMatch(/SHA-256 mismatch/)
  })

  it('automatically falls back to GitHub /releases/latest 302 redirect when api.github.com returns HTTP 403 rate limit', async () => {
    const home = await makeTempDir()
    const rootDir = join(home, 'runtime', 'omp')
    const binaryPayload = Buffer.from('#!/bin/sh\necho "omp 19.9.2"\n', 'utf8')
    const expectedSha = createHash('sha256').update(binaryPayload).digest('hex')

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://api.github.com/repos/can1357/oh-my-pi/releases/latest') {
        return new Response(
          JSON.stringify({ message: 'API rate limit exceeded for 203.0.113.42.' }),
          {
            status: 403,
            statusText: 'Forbidden',
            headers: {
              'x-ratelimit-limit': '60',
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1800),
            },
          },
        )
      }
      if (url === 'https://github.com/can1357/oh-my-pi/releases/latest') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/can1357/oh-my-pi/releases/tag/v19.9.2' },
        })
      }
      if (url === 'https://github.com/can1357/oh-my-pi/releases/download/v19.9.2/SHA256SUMS.txt') {
        return new Response(`${expectedSha}  omp-darwin-arm64\n`, { status: 200 })
      }
      if (url === 'https://github.com/can1357/oh-my-pi/releases/download/v19.9.2/omp-darwin-arm64') {
        return new Response(binaryPayload, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })

    const manager = new ManagedOmpManager({
      rootDir,
      homeDir: home,
      platform: 'darwin',
      arch: 'arm64',
      env: { HOME: home, PATH: '/nonexistent' },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const installed = await manager.installOrUpdate()
    expect(installed.managed).toBe(true)
    expect(installed.activeVersion).toBe('19.9.2')
    expect(installed.error).toBeNull()
  })

  it('formats detailed HTTP rate-limit, upstream message, underlying network cause, and redacted URLs when failures occur', async () => {
    const nowMs = Date.parse('2027-01-02T15:30:00Z')
    const resetEpoch = Math.floor((nowMs + 25 * 60_000) / 1000)
    const rateLimitedRes = new Response(
      JSON.stringify({ message: 'API rate limit exceeded for 198.51.100.9.' }),
      {
        status: 403,
        statusText: 'Forbidden',
        headers: {
          'x-ratelimit-limit': '60',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(resetEpoch),
        },
      },
    )
    const httpErr = await formatOmpHttpError(
      'Querying latest omp release',
      'https://api.github.com/repos/can1357/oh-my-pi/releases/latest',
      rateLimitedRes,
      nowMs,
    )
    expect(httpErr.message).toContain('HTTP 403 Forbidden from https://api.github.com/repos/can1357/oh-my-pi/releases/latest')
    expect(httpErr.message).toContain('GitHub API rate limit exceeded (anonymous quota 60 req/hr per shared IP)')
    expect(httpErr.message).toContain('quota resets in ~25 min (15:55 UTC)')
    expect(httpErr.message).toContain('API rate limit exceeded for 198.51.100.9.')

    const cause = Object.assign(new Error('connect ETIMEDOUT 140.82.114.4:443'), {
      code: 'ETIMEDOUT',
    })
    const netErr = formatOmpNetworkError(
      'Downloading omp v19.9.2',
      'https://user:secret@mirror.example.com/omp?token=supersecret',
      new TypeError('fetch failed', { cause }),
    )
    expect(netErr.message).toContain('https://mirror.example.com/omp?token=***')
    expect(netErr.message).not.toContain('supersecret')
    expect(netErr.message).not.toContain('user:secret')
    expect(netErr.message).toContain('fetch failed (connect ETIMEDOUT 140.82.114.4:443)')
    expect(sanitizeDiagnosticUrl('https://mirror.example.com/omp?api_key=abc')).not.toContain('abc')
  })
})
