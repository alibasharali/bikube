/**
 * The files a Claude Code session changed, as `board files` reports them to the message board
 * (#85 D6): from the Agent tab's What changed parse (#75 D9), every file the whole session wrote,
 * edited, deleted or renamed, in the order first changed. No Node or DOM imports: the CLI sends
 * them, the renderer makes them relative to the calling terminal's folder.
 */
import type { BoardCommand } from './board-args'
import { joinPath, normalizePath } from './agent-file-changes'
import type { FileChange } from './agent-summary'
import { MAX_FILE_PATH, MAX_MESSAGE_FILES } from './message-board'

/** Every path `changes` touch, each once, in the order first changed; a rename gives both. */
export function sessionChangedPaths(changes: readonly FileChange[]): string[] {
  const paths = new Set<string>()
  for (const change of changes) {
    paths.add(change.path)
    if (change.kind === 'rename' && change.to !== undefined) paths.add(change.to)
  }
  return [...paths]
}

export type FilesCommand = Extract<BoardCommand, { command: 'files' }>

/**
 * What `board files <card>` sends for `paths` (D6): the first 50 that fit a message (at most
 * 1,024 characters, longer ones left out) and how many more there are; null for none, which sends
 * nothing.
 */
export function filesReport(card: string, paths: readonly string[]): FilesCommand | null {
  const fitting = paths.filter((p) => p.length > 0 && Array.from(p).length <= MAX_FILE_PATH)
  if (fitting.length === 0) return null
  return {
    command: 'files',
    card,
    files: fitting.slice(0, MAX_MESSAGE_FILES),
    more: Math.max(0, fitting.length - MAX_MESSAGE_FILES)
  }
}

/**
 * `paths` as the message lists them (D6): relative to `folder` without `./`, outside it absolute,
 * a relative path taken as relative to `folder`, each once in order.
 */
export function boardFilePaths(paths: readonly string[], folder: string): string[] {
  const root = normalizePath(folder)
  const shown = new Set<string>()
  for (const path of paths) {
    const full = joinPath(root, path)
    shown.add(full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full)
  }
  return [...shown]
}
