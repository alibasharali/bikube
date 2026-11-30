/**
 * Reopen at launch's record on this machine (#84 D5): `<userData>/bikube-session.json`, 0600,
 * written to a temporary file and renamed. Never in the state file or the Sync folder. Plain TS
 * with an injected fs, so Vitest drives it; synchronous, as the drafts store, so the record the
 * window sends as the app quits is on disk before it says its quit saves were sent.
 */
import { join } from 'node:path'
import { validateReopenRecord, type ReopenRecord } from './reopen-record'

export const REOPEN_FILE = 'bikube-session.json'

/** A file larger than this is not read: no valid record comes near it. */
const MAX_FILE_BYTES = 16 * 1024 * 1024

/** The synchronous fs calls the store needs (a subset of `node:fs`). */
export interface ReopenFs {
  openSync(path: string, flags: 'w', mode: number): number
  writeFileSync(fd: number, data: string, encoding: 'utf8'): void
  fsyncSync(fd: number): void
  closeSync(fd: number): void
  chmodSync(path: string, mode: number): void
  renameSync(from: string, to: string): void
  readFileSync(path: string, encoding: 'utf8'): string
  statSync(path: string): { size: number; isFile(): boolean }
  rmSync(path: string, options: { force: true }): void
}

export interface ReopenStoreOptions {
  /** `<userData>`. */
  dir: string
  fs: ReopenFs
  log?: (message: string) => void
}

export class ReopenStore {
  constructor(private readonly options: ReopenStoreOptions) {}

  private get path(): string {
    return join(this.options.dir, REOPEN_FILE)
  }

  /** The record, entry by entry checked; null with no file or one that isn't a record. */
  read(): ReopenRecord | null {
    const { fs } = this.options
    try {
      const stat = fs.statSync(this.path)
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
      return validateReopenRecord(JSON.parse(fs.readFileSync(this.path, 'utf8')))
    } catch {
      return null
    }
  }

  /** Replaces the record; false, writing nothing, for one that isn't valid or a failed write. */
  save(value: unknown): boolean {
    const record = validateReopenRecord(value)
    if (!record) return false
    const { fs } = this.options
    const tmp = `${this.path}.tmp`
    try {
      const fd = fs.openSync(tmp, 'w', 0o600)
      try {
        fs.writeFileSync(fd, JSON.stringify(record), 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      // A temporary file left by a crash may predate the mode above.
      fs.chmodSync(tmp, 0o600)
      fs.renameSync(tmp, this.path)
      return true
    } catch (err) {
      this.log(`reopen record not saved: ${String(err)}`)
      return false
    }
  }

  /** Removes the record (and a temporary file a failed save left); nothing without one. */
  delete(): void {
    for (const path of [this.path, `${this.path}.tmp`]) {
      try {
        this.options.fs.rmSync(path, { force: true })
      } catch (err) {
        this.log(`reopen record not removed: ${String(err)}`)
      }
    }
  }

  private log(message: string): void {
    ;(this.options.log ?? console.error)(message)
  }
}
