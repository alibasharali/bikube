import {
  absentAuthorChanges,
  boardKnows,
  doneChanges,
  goneTerminals,
  notePullRequestRead,
  worktreeCardsWithMessages
} from '../../core/message-clocks'
import type { WorkspaceState } from '../../core/workspace-store'
import { messageBoard, messageBoardRead, subscribeMessageBoards } from './message-boards'
import { checkPullRequest, onPullRequestRead } from './pull-requests'
import { workspaceStore } from './store'

/** How often worktree cards with messages have their PR read (#85 D11). */
const PR_CHECK_MS = 60 * 60_000

/**
 * The message board's author clocks (#85 D11), sent to main as they change: a card done while in
 * its workspace's last column or once its PR reads merged (whenever the PR chip reads it, and
 * hourly and at launch for worktree cards with messages), and a card or shell gone once removed
 * from its workspace (deleted, or a temporary shell's removal). Main applies them and expires.
 * Whenever a workspace or its board changes, a card its board names that the workspace no longer
 * holds is gone too (deleted on another machine, or while this one was closed), and one it holds
 * again after that has returned (`absentAuthorChanges`).
 */
export function startMessageClocks(): () => void {
  const sent = new Map<string, boolean>()
  /** Cards whose PR read merged this run: a merged PR stays done. */
  const merged = new Set<string>()
  /** Cards whose PR was read this run. */
  const prRead = new Set<string>()
  let state: WorkspaceState = workspaceStore.getState()

  const sendDone = (): void => {
    for (const { workspaceId, authorId, change } of doneChanges(state, merged, prRead, sent)) {
      window.bikube.messages.clock(workspaceId, authorId, change)
    }
  }

  /** Each board read so far as last swept, so an unchanged board and workspace sends nothing. */
  const swept = new Map<string, { workspace: unknown; board: unknown }>()
  const sweep = (): void => {
    for (const workspace of state.workspaces) {
      if (!messageBoardRead(workspace.id)) continue
      const board = messageBoard(workspace.id)
      const last = swept.get(workspace.id)
      if (last?.workspace === workspace && last.board === board) continue
      swept.set(workspace.id, { workspace, board })
      for (const { workspaceId, authorId, change } of absentAuthorChanges(workspace, board)) {
        window.bikube.messages.clock(workspaceId, authorId, change)
      }
    }
  }

  const onStore = (): void => {
    const next = workspaceStore.getState()
    if (next === state) return
    for (const { workspaceId, id } of goneTerminals(state, next)) {
      sent.delete(id)
      if (boardKnows(messageBoard(workspaceId), id)) {
        window.bikube.messages.clock(workspaceId, id, { gone: true })
      }
    }
    state = next
    sendDone()
    sweep()
  }

  const stopPrs = onPullRequestRead((dir, read) => {
    for (const workspace of state.workspaces) {
      for (const card of workspace.cards) {
        if (card.worktree?.path !== dir) continue
        notePullRequestRead(card.id, read, merged, prRead)
      }
    }
    sendDone()
  })

  const checkPrs = (workspaceIds: Iterable<string>): void => {
    for (const id of workspaceIds) {
      const workspace = state.workspaces.find((w) => w.id === id)
      if (!workspace || workspace.host) continue
      for (const card of worktreeCardsWithMessages(workspace, messageBoard(id))) {
        if (card.worktree) checkPullRequest(card.worktree.path)
      }
    }
  }
  // At launch: each workspace's check once its board is first read.
  const checked = new Set<string>()
  const onBoards = (): void => {
    const ready = state.workspaces
      .map((w) => w.id)
      .filter((id) => !checked.has(id) && messageBoardRead(id))
    ready.forEach((id) => checked.add(id))
    checkPrs(ready)
    sweep()
  }
  const timer = setInterval(() => checkPrs(state.workspaces.map((w) => w.id)), PR_CHECK_MS)

  sendDone()
  const stopStore = workspaceStore.subscribe(onStore)
  const stopBoards = subscribeMessageBoards(onBoards)
  onBoards()
  return () => {
    clearInterval(timer)
    stopStore()
    stopBoards()
    stopPrs()
  }
}
