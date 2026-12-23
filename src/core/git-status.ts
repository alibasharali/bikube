/**
 * The Files tab's changes (#55 D10, D16): what `git status` reports inside the shown folder, one
 * letter per path, read by main with read-only git (`rev-parse`, `status`; the runner adds
 * `--no-optional-locks`). Plain TS with git injected, so Vitest drives real repositories.
 */

import type { Git } from './git'

/**
 * `M` modified, `A` added (staged new file), `D` deleted, `U` untracked, `R` renamed, `C`
 * conflicted (unmerged).
 */
export type ChangeLetter = 'M' | 'A' | 'D' | 'U' | 'R' | 'C'

/** One changed path inside the shown folder. */
export interface FileChange {
  /** Relative to the shown folder, `/`-separated. */
  path: string
  letter: ChangeLetter
  /** A rename's old path, relative to the repository as git reports it. */
  from?: string
  /**
   * Lines added and removed against HEAD, staged and unstaged together; an untracked file's
   * lines all added. Absent when git gives none (a binary file, a deleted one's are `removed`
   * only, no commit yet).
   */
  added?: number
  removed?: number
}

export type FolderStatus =
  { ok: true; changes: FileChange[] } | { ok: false; reason: 'not-repository' | 'failed' }

/** When one path is reported twice (deleted from the index, still on disk), the first of these wins. */
const PRIORITY: ChangeLetter[] = ['C', 'D', 'R', 'A', 'M', 'U']

/** The rest of `record` after its first `fields` space-separated fields: the path. */
const pathAfter = (record: string, fields: number): string => {
  let at = 0
  for (let i = 0; i < fields; i++) {
    at = record.indexOf(' ', at) + 1
    if (at === 0) return ''
  }
  return record.slice(at)
}

/**
 * Staged (`x`) and unstaged (`y`) combined into one letter against HEAD (D10). `.A` is an
 * intent-to-add file (`git add -N`): added.
 */
function ordinaryLetter(x: string, y: string): ChangeLetter {
  if (x === 'D' || y === 'D') return 'D'
  if (x === 'A' || y === 'A') return 'A'
  return 'M'
}

/**
 * The most changes `readStatus` returns: a folder with more (a vendored tree left untracked)
 * still lists and marks the first ones, without a renderer re-rendering tens of thousands of rows
 * every poll.
 */
export const CHANGES_MAX = 5000

/**
 * The changes in `git status --porcelain=v2 -z` output, paths relative to the repository: one
 * per path, staged and unstaged combined.
 */
export function parseStatus(stdout: string): FileChange[] {
  const records = stdout.split('\0')
  // Every record ends in NUL, so the last piece is empty; anything else was cut off.
  records.pop()
  const byPath = new Map<string, FileChange>()
  const add = (change: FileChange): void => {
    if (!change.path) return
    const before = byPath.get(change.path)
    if (before && PRIORITY.indexOf(before.letter) <= PRIORITY.indexOf(change.letter)) return
    byPath.set(change.path, change)
  }
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!
    const kind = record[0]
    const x = record[2] ?? '.'
    const y = record[3] ?? '.'
    if (kind === '1') {
      add({ path: pathAfter(record, 8), letter: ordinaryLetter(x, y) })
    } else if (kind === '2') {
      // A rename or copy: the next record is its old path.
      const from = records[++i] ?? ''
      const path = pathAfter(record, 9)
      if (y === 'D') add({ path, letter: 'D' })
      else if (x === 'R' || y === 'R') add({ path, letter: 'R', from })
      else add({ path, letter: 'A' })
    } else if (kind === 'u') {
      add({ path: pathAfter(record, 10), letter: 'C' })
    } else if (kind === '?') {
      // A nested repository is reported as its folder, with a trailing slash.
      add({ path: record.slice(2).replace(/\/$/, ''), letter: 'U' })
    }
  }
  return [...byPath.values()]
}

const NOT_REPOSITORY = /not a git repository|must be run in a work tree/i

/**
 * The changes inside `folder` (D10): staged, unstaged and untracked against HEAD, ignored files
 * left out, with paths relative to `folder` and paths outside it dropped. A rename keeps its old
 * path as git reports it, inside the folder or not. At most `CHANGES_MAX` changes.
 * `not-repository` outside a work tree; `failed` when git fails otherwise (a timeout, output past
 * the runner's limit), so a refresh can keep what it had.
 */
export async function readStatus(
  folder: string,
  git: Git,
  /** Counts the lines of an untracked file, by its path relative to `folder`; null when it can't. */
  countLines?: (path: string) => Promise<number | null>
): Promise<FolderStatus> {
  const prefix = await git(folder, ['rev-parse', '--show-prefix'])
  if (prefix.timedOut) return { ok: false, reason: 'failed' }
  if (prefix.code !== 0) {
    return { ok: false, reason: NOT_REPOSITORY.test(prefix.stderr) ? 'not-repository' : 'failed' }
  }
  const status = await git(folder, [
    '-c',
    'core.quotePath=false',
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--find-renames'
  ])
  // Output cut at the runner's limit may end mid-record: keep the status read before (D12).
  if (status.truncated) return { ok: false, reason: 'failed' }
  if (status.timedOut || status.code !== 0) {
    return {
      ok: false,
      reason: !status.timedOut && NOT_REPOSITORY.test(status.stderr) ? 'not-repository' : 'failed'
    }
  }
  const base = prefix.stdout.replace(/\n$/, '')
  // Each path's lines against HEAD; none in a repository with no commit yet, which is fine.
  const numstat = await git(folder, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--numstat',
    '-z',
    '--find-renames',
    'HEAD'
  ])
  const sizes = numstat.code === 0 && !numstat.truncated ? parseNumstat(numstat.stdout) : new Map()
  const changes: FileChange[] = []
  let counted = 0
  for (const change of parseStatus(status.stdout)) {
    if (!change.path.startsWith(base)) continue
    const path = change.path.slice(base.length)
    if (!path) continue
    let size: { added: number; removed: number } | undefined = sizes.get(change.path)
    // An untracked file is all new: its lines, for the first few such files.
    if (!size && change.letter === 'U' && countLines && counted < UNTRACKED_COUNTED) {
      counted++
      const lines = await countLines(path).catch(() => null)
      if (lines !== null) size = { added: lines, removed: 0 }
    }
    changes.push({ ...change, path, ...size })
    if (changes.length === CHANGES_MAX) break
  }
  return { ok: true, changes }
}

/** How many untracked files have their lines counted per read. */
const UNTRACKED_COUNTED = 100

/**
 * `git diff --numstat -z` by path (a rename's by its new path): `added\tremoved\tpath\0`, a
 * rename `added\tremoved\t\0old\0new\0`; a binary file (`-\t-`) is left out.
 */
export function parseNumstat(stdout: string): Map<string, { added: number; removed: number }> {
  const sizes = new Map<string, { added: number; removed: number }>()
  const fields = stdout.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const [added, removed, path] = fields[i]!.split('\t')
    if (removed === undefined) continue
    const renamed = !path
    const name = renamed ? (fields[i + 2] ?? '') : path
    if (renamed) i += 2
    if (!name || added === '-' || removed === '-') continue
    sizes.set(name, { added: Number(added) || 0, removed: Number(removed) || 0 })
  }
  return sizes
}

/** The new-side lines (1-based) of the hunks in a `git diff -U0`. */
export function hunkLines(diff: string): number[] {
  const lines: number[] = []
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1])
    const count = match[2] === undefined ? 1 : Number(match[2])
    for (let i = 0; i < count && lines.length < 20_000; i++) lines.push(start + i)
  }
  return lines
}

/**
 * The lines of `path` (relative to `folder`) that differ from HEAD, staged or not, for the
 * editor's marks; empty for an unchanged, untracked or unreadable file.
 */
export async function readChangedLines(folder: string, path: string, git: Git): Promise<number[]> {
  if (!path || path.startsWith('-') || path.includes('\0')) return []
  // `:(literal)`: a file really named `*.ts` or `:(top)x` is that file, never a pathspec.
  const diff = await git(folder, ['diff', '-U0', '--no-color', 'HEAD', '--', `:(literal)${path}`])
  return diff.code === 0 && !diff.truncated ? hunkLines(diff.stdout) : []
}

/** Every folder leading to a changed path (D10's dots), `''` (the shown folder) included. */
export function changedFolders(changes: readonly FileChange[]): Set<string> {
  const folders = new Set<string>()
  for (const { path } of changes) {
    const parts = path.split('/')
    for (let i = 0; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
  }
  return folders
}
