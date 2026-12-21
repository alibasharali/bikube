import { useSyncExternalStore } from 'react'

/**
 * The texts an agent wrote into files opened from the changelog, by workspace and the file's path
 * relative to the card's folder: the file editor marks the lines they stand on (and scrolls to
 * the first) when such a file shows. Runtime only; a file opened any other way keeps its marks
 * until they are cleared or the app quits.
 */
interface Marks {
  /** The file's path as the changelog names it, `/` separated. */
  path: string
  texts: string[]
  /** Or the changed lines themselves (1-based), as git has them for a branch's changes. */
  lines?: number[]
  /** Bumped each time it is set, so the editor scrolls again on a second click. */
  version: number
}

const marks = new Map<string, Marks[]>()
const listeners = new Set<() => void>()
let version = 0

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Marks `path` (relative to the folder it was changed in) with what the agent wrote into it. */
export function setChangeMarks(
  workspaceId: string,
  path: string,
  texts: string[],
  lines?: number[]
): void {
  const list = (marks.get(workspaceId) ?? []).filter((m) => m.path !== path)
  if (texts.length > 0 || (lines && lines.length > 0)) {
    list.push({ path, texts, ...(lines && { lines }), version: ++version })
  }
  marks.set(workspaceId, list)
  for (const listener of [...listeners]) listener()
}

/** Takes the marks off the open file `tabId` (its real path). */
export function clearChangeMarks(workspaceId: string, tabId: string): void {
  const found = marksFor(workspaceId, tabId)
  if (found) setChangeMarks(workspaceId, found.path, [])
}

/** The marks of the file whose real path is `tabId`: the longest marked path it ends with. */
function marksFor(workspaceId: string, tabId: string): Marks | null {
  let best: Marks | null = null
  for (const m of marks.get(workspaceId) ?? []) {
    if (tabId !== m.path && !tabId.endsWith(`/${m.path}`)) continue
    if (!best || m.path.length > best.path.length) best = m
  }
  return best
}

export function useChangeMarks(workspaceId: string, tabId: string): Marks | null {
  return useSyncExternalStore(subscribe, () => marksFor(workspaceId, tabId))
}
