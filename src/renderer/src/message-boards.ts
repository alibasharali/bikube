import { useSyncExternalStore } from 'react'
import { emptyMessageBoard, type MessageBoard } from '../../core/message-board'
import { workspaceStore } from './store'

/**
 * The renderer's live copy of every workspace's message board (#85 D14): read from main at launch
 * and for each workspace that appears, then kept by main's `messages:changed` pushes. Main alone
 * writes them; `board post` and `board messages` go to main's store (`board-requests.ts`).
 */
const boards = new Map<string, MessageBoard>()
const listeners = new Set<() => void>()
const asked = new Set<string>()

function put(workspaceId: string, board: MessageBoard): void {
  boards.set(workspaceId, board)
  for (const listener of [...listeners]) listener()
}

/** Asks main for the boards of workspaces not asked for yet. */
function askForNew(): void {
  const ids = workspaceStore
    .getState()
    .workspaces.map((w) => w.id)
    .filter((id) => !asked.has(id))
  if (ids.length === 0) return
  ids.forEach((id) => asked.add(id))
  void window.bikube.messages.list(ids).then((read) => {
    // A push that came meanwhile is newer than this read.
    for (const [id, board] of Object.entries(read)) if (!boards.has(id)) put(id, board)
  })
}

/** Starts the live copy: main's pushes, and a read for each workspace as it appears. */
export function startMessageBoards(): () => void {
  const stopPushes = window.bikube.messages.onChanged(put)
  askForNew()
  const stopStore = workspaceStore.subscribe(askForNew)
  return () => {
    stopPushes()
    stopStore()
  }
}

/** Calls `listener` after any board changes or is first read; returns an unsubscribe. */
export function subscribeMessageBoards(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether the workspace's board was read from main yet. */
export const messageBoardRead = (workspaceId: string): boolean => boards.has(workspaceId)

/** The workspace's board as last known: empty until read. */
export function messageBoard(workspaceId: string): MessageBoard {
  return boards.get(workspaceId) ?? EMPTY
}

const EMPTY = emptyMessageBoard()

/** The workspace's board, redrawn on every change. */
export function useMessageBoard(workspaceId: string): MessageBoard {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => messageBoard(workspaceId)
  )
}

/** Deletes a deleted workspace's board in main (#85 D13). */
export function deleteMessageBoard(workspaceId: string): void {
  boards.delete(workspaceId)
  asked.delete(workspaceId)
  window.bikube.messages.deleteBoard(workspaceId)
}
