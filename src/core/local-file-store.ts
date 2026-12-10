/**
 * One JSON file in `<userData>` that is this machine's only (workflows, notifications):
 * 0600, written to a temporary file and renamed, every read and save passed through `validate`.
 * Plain TS with an injected synchronous fs (the reopen store's), so Vitest drives it.
 */
import { join } from 'node:path'
import type { ReopenFs } from './reopen-store'

/** A file larger than this is not read. */
const MAX_FILE_BYTES = 16 * 1024 * 1024

export interface LocalFileStoreOptions<T> {
  /** `<userData>`. */
  dir: string
  file: string
  /** An older name of the file, read while `file` doesn't exist yet. */
  legacyFile?: string
  /** The value in what was read or sent, anything malformed dropped. */
  validate: (raw: unknown) => T
  fs: ReopenFs
  log?: (message: string) => void
}

export class LocalFileStore<T> {
  constructor(private readonly options: LocalFileStoreOptions<T>) {}

  private get path(): string {
    return join(this.options.dir, this.options.file)
  }

  /** The file's value; `validate`'s reading of nothing with no file or an unreadable one. */
  read(): T {
    const { fs, validate, dir, legacyFile } = this.options
    for (const path of [this.path, ...(legacyFile ? [join(dir, legacyFile)] : [])]) {
      try {
        const stat = fs.statSync(path)
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return validate(undefined)
        return validate(JSON.parse(fs.readFileSync(path, 'utf8')))
      } catch {
        // Missing or unreadable: the older file, if any, else nothing.
      }
    }
    return validate(undefined)
  }

  /** Replaces the file with `value` as `validate` reads it; false for a failed write. */
  save(value: unknown): boolean {
    const { fs, validate } = this.options
    const tmp = `${this.path}.tmp`
    try {
      const fd = fs.openSync(tmp, 'w', 0o600)
      try {
        fs.writeFileSync(fd, JSON.stringify(validate(value)), 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      // A temporary file left by a crash may predate the mode above.
      fs.chmodSync(tmp, 0o600)
      fs.renameSync(tmp, this.path)
      return true
    } catch (err) {
      ;(this.options.log ?? console.error)(`${this.options.file} not saved: ${String(err)}`)
      return false
    }
  }
}
