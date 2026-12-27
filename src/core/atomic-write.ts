import { randomUUID } from 'node:crypto'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const MAX_RENAME_ATTEMPTS = 10
let writeSequence = 0

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface AtomicWriteOptions {
  readonly mode?: number
  /** Test hook for simulating transient Windows NTFS rename contention. */
  readonly renameImpl?: (oldPath: string, newPath: string) => Promise<void>
  readonly platform?: NodeJS.Platform
}

/**
 * Write UTF-8 text via a unique sibling temp file and rename into place.
 *
 * On Windows NTFS, concurrent `readFile` handles or file-filter scanners can
 * transiently fail `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)` with
 * `EPERM` / `EACCES` / `EBUSY`. Bounded retries absorb transient locks, and a
 * final Windows-only direct write fallback avoids crashing state checkpoints.
 */
export async function atomicWriteFile(
  path: string,
  content: string,
  options?: AtomicWriteOptions,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  writeSequence += 1
  const tempPath = `${path}.${process.pid}.${writeSequence}.${randomUUID().slice(0, 8)}.tmp`
  const mode = options?.mode ?? 0o600
  const renameFn = options?.renameImpl ?? rename
  const platform = options?.platform ?? process.platform

  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode })
    let lastError: unknown
    for (let attempt = 0; attempt < MAX_RENAME_ATTEMPTS; attempt += 1) {
      try {
        await renameFn(tempPath, path)
        return
      } catch (error) {
        lastError = error
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (!code || !RETRYABLE_RENAME_CODES.has(code)) {
          throw error
        }
        if (attempt + 1 < MAX_RENAME_ATTEMPTS) {
          await sleep(15 * (attempt + 1))
        }
      }
    }
    if (platform === 'win32') {
      await writeFile(path, content, { encoding: 'utf8', mode })
      await unlink(tempPath).catch(() => undefined)
      return
    }
    throw lastError
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}
