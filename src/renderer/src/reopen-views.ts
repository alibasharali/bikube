import type { WorkspaceViewEntry } from '../../core/view-memory'

/**
 * Reopen at launch's views (#84 D1.5, D9): what each workspace showed when Bikube quit, handed to
 * App, whose state holds the views and the open Agent setup and Message board (#85) rows. Asked for before App has mounted
 * (the launch plan runs as the first render is scheduled), so they wait here until it listens.
 */
export type ReopenedView =
  | { kind: 'view'; workspaceId: string; view: WorkspaceViewEntry }
  | { kind: 'agentSetupRow'; workspaceId: string }
  | { kind: 'messagesRow'; workspaceId: string }

let handler: ((view: ReopenedView) => void) | null = null
const waiting: ReopenedView[] = []

/** App applies each reopened view; those asked for before it listened come at once. */
export function onReopenedView(fn: (view: ReopenedView) => void): () => void {
  handler = fn
  for (const view of waiting.splice(0)) fn(view)
  return () => {
    if (handler === fn) handler = null
  }
}

/** Shows a reopened view: the workspace's view (when it has none yet) or its Agent setup or Message board row. */
export function showReopenedView(view: ReopenedView): void {
  if (handler) handler(view)
  else waiting.push(view)
}
