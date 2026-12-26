import { lstat, mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Return a release function, or undefined if another owner outlasted the wait. */
export async function acquireSyncLock(
  root: string,
  kind: 'schedule' | 'write',
  {
    signal,
    waitMs = kind === 'write' ? 10_000 : 0,
  }: { signal?: AbortSignal; waitMs?: number } = {},
): Promise<(() => Promise<void>) | undefined> {
  if (!Number.isSafeInteger(waitMs) || waitMs < 0) throw new RangeError('Invalid sync lock wait.')
  signal?.throwIfAborted()
  const deadline = performance.now() + waitMs
  const copy = await stat(root, { bigint: true })
  if (!copy.isDirectory()) throw new Error('Expected a Records directory.')

  // Profiles and temporary directories can differ between CLI and Desktop.
  // Use the directory identity so aliases and renames still share one owner.
  const directory = join(homedir(), '.kiroku-locks')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const info = await lstat(directory)
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  )
    throw new Error('Expected a private sync lock directory.')

  // Keep the inode in place. Closing the connection or exiting the process
  // releases the transaction without a stale-owner timer or an unlink race.
  const { DatabaseSync } = await import('node:sqlite')
  signal?.throwIfAborted()
  const db = new DatabaseSync(join(directory, `${copy.dev}-${copy.ino}-${kind}.sqlite`))
  let acquired = false
  try {
    do {
      try {
        db.exec('BEGIN EXCLUSIVE')
        acquired = true
        return async () => {
          if (db.isOpen) db.close()
        }
      } catch (error) {
        // SQLITE_BUSY. Permissions, I/O failures and corrupt files must surface.
        if (!(error instanceof Error && 'errcode' in error && error.errcode === 5)) throw error
      }
      const remaining = deadline - performance.now()
      if (remaining <= 0) return
      try {
        await sleep(Math.min(50, remaining), undefined, { signal })
      } catch (error) {
        // Keep the caller's deadline reason instead of the timer's AbortError.
        signal?.throwIfAborted()
        throw error
      }
      signal?.throwIfAborted()
    } while (performance.now() < deadline)
  } finally {
    if (!acquired) db.close()
  }
}
