import { GRAPH_LIMIT, type GitGraph } from '../../core/git-graph'

/**
 * Asking App to show a workspace's Git view from anywhere in the page (the Files tab's button
 * lives in the side panel).
 */
type Listener = (workspaceId: string) => void
const listeners = new Set<Listener>()

export function showGitView(workspaceId: string): void {
  for (const listener of [...listeners]) listener(workspaceId)
}

export function onShowGitView(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** What each workspace's Git view was showing, for the run: like a window brought back. */
interface Memory {
  selected: string | null
  limit: number
  scrollTop: number
  /** The last graph read, shown at once when the view comes back. */
  graph?: GitGraph | null
}
const memory = new Map<string, Memory>()
export const remembered = (workspaceId: string): Memory => {
  let own = memory.get(workspaceId)
  if (!own) memory.set(workspaceId, (own = { selected: null, limit: GRAPH_LIMIT, scrollTop: 0 }))
  return own
}
/** The view was closed: it opens fresh the next time. */
export const forgetGitView = (workspaceId: string): void => void memory.delete(workspaceId)
