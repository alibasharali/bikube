/**
 * What the Message board view shows (#85 D16, D18) and its confirmations (D13): the board's
 * messages grouped by author, filtered by author and kind, the toolbar badge's label, and which
 * listed files open in the file editor. Node-free: the renderer runs it.
 */

import { normalizePath } from './agent-file-changes'
import { pathInFolder } from './agent-outputs-view'
import type { Workspace } from './workspace-store'
import { shellCard } from './workspace-shells'
import {
  cleanMessageText,
  MAX_MESSAGE_TEXT,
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

/**
 * What the message board is (#85 D20): Settings > Agents' explanation, and the view's off prompt
 * (D21).
 */
export const MESSAGE_BOARD_EXPLANATION =
  'A shared board per workspace where its agents post what they plan, what they are doing and ' +
  'which files they changed, and read what the others posted, so cards in other worktrees or ' +
  'branches avoid duplicate work and merge conflicts. You read it and comment from the ' +
  "workspace's Message board button. A card's messages go 72 hours after it is done."

/** The New and Edit workspace dialogs' Message board switch's line (D19). */
export const MESSAGE_BOARD_SWITCH_LINE = 'Agents share what they plan, do and changed here.'

/** The off prompt's heading (D21). */
export const messageBoardOffHeading = (workspaceName: string): string =>
  `The message board is off for ${workspaceName}`

/** The off prompt's last line (D21). */
export const MESSAGE_BOARD_OFF_SETTINGS_LINE =
  'New workspaces can start with it on in Settings > Agents.'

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
 * The folder a message's relative paths are resolved against (D18): where its author runs now, the
 * folder `board files` makes them relative to (`callingTerminal`'s `directory`): a card's own (a
 * worktree card's in its worktree, a repository subfolder's in the same subfolder there), a named
 * shell's as `shellCard` gives it (its `runIn` worktree card's while that card has its worktree),
 * else the workspace folder.
 */
export function messageFilesFolder(workspace: Workspace, author: MessageAuthor): string {
  if (author.id === undefined) return workspace.directory
  if (author.kind === 'card') {
    return workspace.cards.find((c) => c.id === author.id)?.directory ?? workspace.directory
  }
  if (author.kind === 'shell') {
    const shell = workspace.shells.find((s) => s.id === author.id)
    return shell ? shellCard(workspace, shell).directory : workspace.directory
  }
  return workspace.directory
}

/**
 * A listed file's path relative to `folder` (`messageFilesFolder`) when it is inside it (D18): a
 * relative path (as `board post` asks for) that stays inside, or an absolute one under the folder;
 * null for anything else, which shows as plain text.
 */
export function messageFileTarget(folder: string, path: string): string | null {
  if (!folder.startsWith('/') || path === '' || path.startsWith('~')) return null
  const absolute = path.startsWith('/') ? path : `${folder}/${path}`
  return pathInFolder(folder, normalizePath(absolute))
}

/**
 * The comment box's `To` options after `Everyone` (D10): the workspace's cards and named shells
 * (a temporary shell is never on the saved board, so main couldn't check it), by title. Main
 * takes the same ids as a comment's `to`.
 */
export function commentTargets(
  workspace: Pick<Workspace, 'cards' | 'shells'>
): { id: string; title: string }[] {
  return [
    ...workspace.cards.map((c) => ({ id: c.id, title: c.title })),
    ...workspace.shells.filter((s) => !s.temporary).map((s) => ({ id: s.id, title: s.name }))
  ].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

/** Past this many characters the comment box shows its counter (D18). */
export const COMMENT_COUNTER_FROM = 1800

const MAX_COMMENT_LABEL = MAX_MESSAGE_TEXT.toLocaleString('en-US')

/** A comment's length as main will count it: cleaned, in characters. */
export const commentLength = (text: string): number => Array.from(cleanMessageText(text)).length

/**
 * The comment box's counter (D18): null up to 1,800 characters, else `<n> / 2,000`, `over` past
 * 2,000, when Post is off.
 */
export function commentCounter(text: string): { label: string; over: boolean } | null {
  // Cleaning can only shorten it: a text this short needs no count.
  if (text.length <= COMMENT_COUNTER_FROM) return null
  const n = commentLength(text)
  if (n <= COMMENT_COUNTER_FROM) return null
  return {
    label: `${n.toLocaleString('en-US')} / ${MAX_COMMENT_LABEL}`,
    over: n > MAX_MESSAGE_TEXT
  }
}
