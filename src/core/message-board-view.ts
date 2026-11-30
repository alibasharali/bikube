/**
 * What the Message board view shows (#85 D16, D18) and its confirmations (D13): the board's
 * messages grouped by author, filtered by author and kind, the toolbar badge's label, and which
 * listed files open in the file editor. Node-free: the renderer runs it.
 */

import { normalizePath } from './agent-file-changes'
import { pathInFolder } from './agent-outputs-view'
import {
  messageAuthorKey,
  type BoardMessage,
  type MessageAuthor,
  type MessageBoard,
  type MessageThread
} from './message-board'

/** The Kind chips (D18), `All` first. */
export const KIND_FILTERS = [
  'all',
  'plan',
  'progress',
  'done',
  'warning',
  'files',
  'comment'
] as const
export type KindFilter = (typeof KIND_FILTERS)[number]

/** The filter row (D18): an author by its key (`messageAuthorKey`), null for All, and a kind. */
export interface MessageFilter {
  author: string | null
  kind: KindFilter
}

export const ALL_MESSAGES: MessageFilter = { author: null, kind: 'all' }

export const EMPTY_BOARD_TEXT = 'No messages yet. Agents post here with board post.'
export const NO_MATCH_TEXT = 'No messages match the filter.'

/** One author's group (D18). */
export interface AuthorGroup {
  /** `messageAuthorKey`: the author's id, '' for the user. */
  key: string
  /** As its newest message names it, its title as it was at posting. */
  author: MessageAuthor
  /** Its newest message's branch, if any. */
  branch?: string
  /** The messages the filter shows, newest first, each with its replies oldest first. */
  messages: MessageThread[]
  /** All its messages, whatever the filter shows: what Delete all deletes (D13). */
  total: number
}

const newestFirst = (a: BoardMessage, b: BoardMessage): number =>
  b.updatedAt - a.updatedAt || b.postedAt - a.postedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** The board's top-level messages, newest first, each with its replies oldest first. */
function threads(board: MessageBoard): MessageThread[] {
  const replies = new Map<string, BoardMessage[]>()
  for (const m of board.messages) {
    if (m.replyTo !== undefined) replies.set(m.replyTo, [...(replies.get(m.replyTo) ?? []), m])
  }
  return board.messages
    .filter((m) => m.replyTo === undefined)
    .sort(newestFirst)
    .map((m) => ({
      ...m,
      replies: [...(replies.get(m.id) ?? [])].sort(
        (a, b) => a.postedAt - b.postedAt || a.updatedAt - b.updatedAt
      )
    }))
}

/**
 * The groups the view shows (D18): by author, ordered by their newest message shown, messages
 * newest first; a group the filter leaves empty is left out.
 */
export function boardGroups(board: MessageBoard, filter: MessageFilter): AuthorGroup[] {
  const groups = new Map<string, AuthorGroup>()
  for (const thread of threads(board)) {
    const key = messageAuthorKey(thread.author)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        author: thread.author,
        ...(thread.branch !== undefined && { branch: thread.branch }),
        messages: [],
        total: 0
      }
      groups.set(key, group)
    }
    group.total++
    if (filter.author !== null && filter.author !== key) continue
    if (filter.kind !== 'all' && filter.kind !== thread.kind) continue
    group.messages.push(thread)
  }
  return [...groups.values()]
    .filter((g) => g.messages.length > 0)
    .sort((a, b) => newestFirst(a.messages[0], b.messages[0]))
}

/** The Author select's options after `All` (D18): each author by title. */
export function authorOptions(board: MessageBoard): { key: string; title: string }[] {
  return boardGroups(board, ALL_MESSAGES)
    .map((g) => ({ key: g.key, title: g.author.title }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
}

/** The toolbar badge (D16): none at 0, `99+` above 99. */
export function badgeLabel(count: number): string | null {
  if (count <= 0) return null
  return count > 99 ? '99+' : String(count)
}

const messages = (n: number): string => `${n} ${n === 1 ? 'message' : 'messages'}`

/** The header's count (D18). */
export const messageCountLabel = messages

/** Delete all's question (D13). */
export const deleteAuthorQuestion = (n: number, title: string): string =>
  `Delete ${messages(n)} from ${title}?`

/** Clear board's question (D13). */
export const clearBoardQuestion = (n: number, workspaceName: string): string =>
  `Delete all ${messages(n)} on ${workspaceName}'s message board?`

/**
 * A listed file's path relative to the workspace folder when it is inside it (D18): a relative
 * path (as `board post` asks for) that stays inside, or an absolute one under the folder; null for
 * anything else, which shows as plain text.
 */
export function messageFileTarget(folder: string, path: string): string | null {
  if (!folder.startsWith('/') || path === '' || path.startsWith('~')) return null
  const absolute = path.startsWith('/') ? path : `${folder}/${path}`
  return pathInFolder(folder, normalizePath(absolute))
}
