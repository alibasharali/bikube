import { useSyncExternalStore } from 'react'
import { START_WAIT_MS } from '../../core/board-protocol'
import { ReopenPending } from '../../core/reopen-pending'
import { cardPanes, cardTerminals } from './card-terminals'
import { conversationCheck } from './conversation-checks'
import { findTerminalIn } from './orchestrator'
import { pendingWorktreeRun } from './pending-worktrees'

/**
 * Reopen at launch's pending terminals (#84 D3) for this run: listed in the sidebar `Not started`
 * until first shown. `startCard` takes one out as its start begins, whatever opened it, and its
 * split layout comes back once its main pane spawned.
 */

/** How often a pending terminal's start is read until its main pane spawned, in ms. */
const POLL_MS = 50

const isRunning = (id: string): boolean => cardTerminals().runState(id)?.kind === 'running'

/**
 * Resolves true once the terminal's main pane has spawned; false once its start is over without
 * (failed, or stopped with no conversation check or pending worktree under way), or after
 * `START_WAIT_MS`.
 */
function whenSpawned(id: string): Promise<boolean> {
  const deadline = Date.now() + START_WAIT_MS
  return new Promise((resolve) => {
    const read = (): void => {
      const terminals = cardTerminals()
      if (terminals.sessionId(id) !== undefined && isRunning(id)) return resolve(true)
      const state = terminals.runState(id)?.kind
      const waiting = conversationCheck(id) !== undefined || pendingWorktreeRun(id) !== undefined
      if (state === 'failed' || (state !== 'running' && !waiting) || Date.now() >= deadline) {
        return resolve(false)
      }
      setTimeout(read, POLL_MS)
    }
    // After the start that took it out of the pending set has run.
    setTimeout(read, 0)
  })
}

const pending = new ReopenPending({
  isRunning,
  whenSpawned,
  restoreLayout: async (workspaceId, id, layout) => {
    const card = findTerminalIn(workspaceId, id)
    if (card && isRunning(id)) await cardPanes().restore(card, layout)
  }
})

/** The pending terminals of this run. */
export function reopenPending(): ReopenPending {
  return pending
}

/** Whether the card, shell, temporary shell or Orchestrator is pending (not started yet). */
export function isReopenPending(id: string): boolean {
  return pending.has(id)
}

let version = 0
pending.subscribe(() => {
  version += 1
})

const subscribe = (listener: () => void): (() => void) => pending.subscribe(listener)

/** Changes each time the pending set does, for a component listing pending terminals. */
export function useReopenPendingVersion(): number {
  return useSyncExternalStore(subscribe, () => version)
}

/** `isReopenPending`, for a component. */
export function useReopenPending(id: string): boolean {
  return useSyncExternalStore(subscribe, () => pending.has(id))
}
