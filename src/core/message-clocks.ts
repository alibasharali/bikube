/**
 * Which message board authors' clocks change as the board changes (#85 D11): a card is done while
 * it is in its workspace's last column (Kanban order, Grid workspaces too) or its worktree's pull
 * request reads merged; a card or shell removed from a workspace still there is gone. Node-free:
 * the renderer runs it on each store change and sends the changes to main.
 */
import type { AuthorClockChange, MessageBoard } from './message-board'
import type { Card, Workspace, WorkspaceState } from './workspace-store'

export interface ClockUpdate {
  workspaceId: string
  authorId: string
  change: AuthorClockChange
}

/**
 * The done changes of every card since `sent` (each card's done state as last sent, updated in
 * place): done in the last column or in `merged`. A worktree card's first "not done" waits until
 * its PR was read (`prRead`), so a merged card moved out of the last column before a restart isn't
 * taken as not done before its PR is read again.
 */
export function doneChanges(
  state: WorkspaceState,
  merged: ReadonlySet<string>,
  prRead: ReadonlySet<string>,
  sent: Map<string, boolean>
): ClockUpdate[] {
  const updates: ClockUpdate[] = []
  for (const workspace of state.workspaces) {
    const last = workspace.columns[workspace.columns.length - 1]?.id
    for (const card of workspace.cards) {
      const done = card.columnId === last || merged.has(card.id)
      const before = sent.get(card.id)
      if (before === done) continue
      if (!done && before === undefined && card.worktree && !prRead.has(card.id)) continue
      sent.set(card.id, done)
      updates.push({ workspaceId: workspace.id, authorId: card.id, change: { done } })
    }
  }
  return updates
}

/** The cards and shells in `before` that a workspace still in `after` no longer holds. */
export function goneTerminals(
  before: WorkspaceState,
  after: WorkspaceState
): { workspaceId: string; id: string }[] {
  const gone: { workspaceId: string; id: string }[] = []
  for (const was of before.workspaces) {
    const now = after.workspaces.find((w) => w.id === was.id)
    if (!now || now === was) continue
    const ids = new Set([...now.cards.map((c) => c.id), ...now.shells.map((s) => s.id)])
    for (const { id } of [...was.cards, ...was.shells]) {
      if (!ids.has(id)) gone.push({ workspaceId: was.id, id })
    }
  }
  return gone
}

/**
 * Whether `board` holds anything a gone terminal's clock decides: its clock, messages, comments to
 * it, its read mark.
 */
export const boardKnows = (board: MessageBoard, id: string): boolean =>
  board.authors[id] !== undefined ||
  board.readMarks[id] !== undefined ||
  board.messages.some((m) => m.author.id === id || m.to === id)

/** The workspace's worktree cards with a message on `board`, whose PR is read hourly (D11). */
export const worktreeCardsWithMessages = (workspace: Workspace, board: MessageBoard): Card[] =>
  workspace.cards.filter(
    (card) => card.worktree && board.messages.some((m) => m.author.id === card.id)
  )
