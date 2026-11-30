/**
 * Which message board authors' clocks change as the board changes (#85 D11): a card is done while
 * it is in its workspace's last column (Kanban order, Grid workspaces too) or its worktree's pull
 * request reads merged; a card or shell removed from a workspace still there is gone. Node-free:
 * the renderer runs it on each store change and sends the changes to main.
 */
import type { AuthorClockChange, MessageBoard } from './message-board'
import { isOrchestratorId } from './orchestrator'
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

/**
 * The clock changes `board` needs as `workspace` now stands (D11): every card the board names (an
 * author of kind card, or a comment's addressee not marked a shell) that the workspace no longer
 * holds and whose clock isn't gone is gone, so a machine that saw no deletion (it was closed, or
 * its card's clock had already run out and been dropped) still expires its messages (D12); and a
 * card or shell the workspace holds whose clock reads gone has returned (its messages synced in
 * before the card itself, #85 D15). The Orchestrator and shells are never taken as gone here: a
 * temporary shell lives on one machine only.
 */
export function absentAuthorChanges(workspace: Workspace, board: MessageBoard): ClockUpdate[] {
  const held = new Set([...workspace.cards.map((c) => c.id), ...workspace.shells.map((s) => s.id)])
  const cards = new Set<string>()
  for (const m of board.messages) {
    if (m.author.kind === 'card' && m.author.id !== undefined) cards.add(m.author.id)
    if (m.author.kind === 'user' && m.to !== undefined && !m.toShell) cards.add(m.to)
  }
  const updates: ClockUpdate[] = []
  const update = (authorId: string, change: AuthorClockChange): void => {
    updates.push({ workspaceId: workspace.id, authorId, change })
  }
  for (const id of cards) {
    if (held.has(id) || isOrchestratorId(id) || board.authors[id]?.goneAt !== undefined) continue
    update(id, { gone: true })
  }
  for (const [id, clock] of Object.entries(board.authors)) {
    if (held.has(id) && clock.goneAt !== undefined) update(id, { returned: true })
  }
  return updates
}

/**
 * A worktree card's PR read noted for `doneChanges` (D11): merged keeps it done for the run, and
 * only a read that found a PR counts as read; a read with none (no `gh`, an expired login, no PR)
 * decides nothing, so a merged PR read at an earlier launch stays done.
 */
export function notePullRequestRead(
  cardId: string,
  read: { pr: { state: string } | null },
  merged: Set<string>,
  prRead: Set<string>
): void {
  if (read.pr === null) return
  prRead.add(cardId)
  if (read.pr.state === 'merged') merged.add(cardId)
}
