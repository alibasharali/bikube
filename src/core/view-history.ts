/**
 * The views each workspace showed in its main area, most recent first, so a closed one gives way
 * to the one shown before it, as a closed tab does. Runtime only, Node-free.
 */
import type { ViewMemory, WorkspaceViewEntry } from './view-memory'

export type ViewHistory = Readonly<Record<string, readonly WorkspaceViewEntry[]>>

/** What tells two views apart: a card by its id, every other kind once per workspace. */
export const viewKey = (entry: WorkspaceViewEntry): string =>
  entry.kind === 'card' ? `card:${entry.cardId}` : entry.kind

/** Every workspace's view in `views` is its most recent one. */
export function noteViews(history: ViewHistory, views: ViewMemory): ViewHistory {
  let next = history
  for (const [workspaceId, entry] of Object.entries(views)) {
    const own = next[workspaceId] ?? []
    if (own[0] && viewKey(own[0]) === viewKey(entry)) continue
    const key = viewKey(entry)
    next = { ...next, [workspaceId]: [entry, ...own.filter((e) => viewKey(e) !== key)] }
  }
  return next
}

/**
 * The view with key `closed` closed in its workspace: the history without it (and without the
 * ones no longer open, by `isOpen`), and the most recent one left, null for the board.
 */
export function closeView(
  history: ViewHistory,
  workspaceId: string,
  closed: string,
  isOpen: (entry: WorkspaceViewEntry) => boolean
): { history: ViewHistory; previous: WorkspaceViewEntry | null } {
  const left = (history[workspaceId] ?? []).filter((e) => viewKey(e) !== closed && isOpen(e))
  return { history: { ...history, [workspaceId]: left }, previous: left[0] ?? null }
}
