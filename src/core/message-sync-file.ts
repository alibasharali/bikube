/**
 * The Sync folder's `bikube-messages.json` (#85 D15): every synced workspace's messages,
 * tombstones and author clocks (never read marks or `lastSeen`, which are this machine's), its
 * check, and the merge of two copies. Node-free plain TS, so Vitest drives it.
 */
import {
  expireBoard,
  MAX_BOARD_MESSAGES,
  MESSAGES_EXPIRY_MS,
  parseMessageBoard,
  type AuthorClock,
  type BoardMessage,
  type MessageBoard
} from './message-board'

export const MESSAGES_SYNC_FILE_NAME = 'bikube-messages.json'

/** A workspace's board as the Sync folder holds it (D15). */
export interface SyncedBoard {
  messages: BoardMessage[]
  tombstones: Record<string, number>
  authors: Record<string, AuthorClock>
}

/** The file's workspaces by id. */
export type SyncedBoards = Record<string, SyncedBoard>

export type MessagesFileResult = { ok: true; boards: SyncedBoards } | { ok: false; reason: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The synced part of a board on this machine. */
export const syncedPart = (board: SyncedBoard): SyncedBoard => ({
  messages: board.messages,
  tombstones: board.tombstones,
  authors: board.authors
})

const isEmpty = (board: SyncedBoard): boolean =>
  board.messages.length === 0 &&
  Object.keys(board.tombstones).length === 0 &&
  Object.keys(board.authors).length === 0

/**
 * The file's contents: valid when it is JSON, `version` is 1 and `workspaces` an object; a
 * workspace or message within that isn't one is dropped. Anything else is unreadable (#13 D12: never
 * written over).
 */
export function parseMessagesFile(text: string): MessagesFileResult {
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch (err) {
    return { ok: false, reason: `not JSON: ${String(err)}` }
  }
  if (!isRecord(file) || file.version !== 1) return { ok: false, reason: 'not version 1' }
  if (!isRecord(file.workspaces)) return { ok: false, reason: 'no workspaces' }
  const boards: SyncedBoards = {}
  for (const [id, value] of Object.entries(file.workspaces)) {
    if (!isRecord(value)) continue
    const board = parseMessageBoard({ ...value, version: 1, readMarks: {} })
    if (!board) continue
    const synced = syncedPart({
      ...board,
      messages: board.messages.filter((m) => m.workspaceId === id)
    })
    if (!isEmpty(synced)) boards[id] = synced
  }
  return { ok: true, boards }
}

const sortedRecord = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0

/** A board in one fixed form: messages by id, every record's keys sorted. */
function canonical(board: SyncedBoard): SyncedBoard {
  return {
    messages: [...board.messages].sort(byId),
    tombstones: sortedRecord(board.tombstones),
    authors: sortedRecord(board.authors)
  }
}

/**
 * The file's text for `boards` (D15): workspaces by id, empty boards left out, each in one fixed
 * form, so equal boards always give equal text (no echo, #13 D4).
 */
export function serializeMessagesFile(boards: SyncedBoards): string {
  const workspaces: SyncedBoards = {}
  for (const [id, board] of Object.entries(sortedRecord(boards))) {
    if (!isEmpty(board)) workspaces[id] = canonical(board)
  }
  return `${JSON.stringify({ version: 1, workspaces }, null, 2)}\n`
}

/** Whether two boards hold the same messages, tombstones and clocks. */
export const sameSynced = (a: SyncedBoard, b: SyncedBoard): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

/** Which of two versions of one entry wins: the newer `time`, else the larger text, so every machine picks alike. */
function newer<T>(a: T, b: T, time: (v: T) => number): T {
  const ta = time(a)
  const tb = time(b)
  if (ta !== tb) return ta > tb ? a : b
  return JSON.stringify(b) > JSON.stringify(a) ? b : a
}

/**
 * One author's two clocks (D12, D15): the newer `at` wins, but when both are done (or both gone)
 * and the newer one has been so since before the older one's last change (no clear can have come
 * between them), the earlier `doneAt` (`goneAt`) is kept; a newer clock done again after the older
 * one changed (moved out of the last column and back) keeps its own time.
 */
function mergeClocks(a: AuthorClock, b: AuthorClock): AuthorClock {
  const won = newer(a, b, (c) => c.at)
  const lost = won === a ? b : a
  const merged = { ...won }
  for (const key of ['doneAt', 'goneAt'] as const) {
    const mine = won[key]
    const theirs = lost[key]
    if (mine !== undefined && theirs !== undefined && mine <= lost.at) {
      merged[key] = Math.min(mine, theirs)
    }
  }
  return merged
}

/**
 * Two copies of a board merged (D15): messages by id (the newer `updatedAt` wins), tombstones
 * unioned (a tombstoned id and its replies removed), author clocks per author by the newer `at`;
 * then everything over `expiryMs` old at `now` dropped as `expireBoard` drops it (old tombstones,
 * expired messages, long gone clocks), and the oldest messages past 500 as `addMessage` drops them.
 * Messages keep `a`'s order, `b`'s new ones after them.
 */
export function mergeSynced(
  a: SyncedBoard,
  b: SyncedBoard,
  now: number,
  expiryMs: number = MESSAGES_EXPIRY_MS
): SyncedBoard {
  const tombstones = { ...a.tombstones }
  for (const [id, at] of Object.entries(b.tombstones)) {
    tombstones[id] = Math.max(at, tombstones[id] ?? at)
  }
  const authors = { ...a.authors }
  for (const [id, clock] of Object.entries(b.authors)) {
    const mine = authors[id]
    authors[id] = mine ? mergeClocks(mine, clock) : clock
  }
  const byMessage = new Map<string, BoardMessage>()
  for (const m of a.messages) byMessage.set(m.id, m)
  for (const m of b.messages) {
    const mine = byMessage.get(m.id)
    byMessage.set(m.id, mine ? newer(mine, m, (x) => x.updatedAt) : m)
  }
  const dead = (m: BoardMessage): boolean =>
    m.id in tombstones || (m.replyTo !== undefined && m.replyTo in tombstones)
  let messages = [...byMessage.values()].filter((m) => !dead(m))
  if (messages.length > MAX_BOARD_MESSAGES) messages = newestMessages(messages)
  const board: MessageBoard = { version: 1, messages, tombstones, authors, readMarks: {} }
  return syncedPart(expireBoard(board, now, expiryMs))
}

/** The newest 500 messages by `updatedAt` (replies count), a dropped message's replies with it. */
function newestMessages(messages: BoardMessage[]): BoardMessage[] {
  const order = [...messages].sort(
    (x, y) => y.updatedAt - x.updatedAt || y.postedAt - x.postedAt || byId(y, x)
  )
  const kept = new Set(order.slice(0, MAX_BOARD_MESSAGES).map((m) => m.id))
  return messages.filter(
    (m) => kept.has(m.id) && (m.replyTo === undefined || kept.has(m.replyTo) || !has(m.replyTo))
  )
  function has(id: string): boolean {
    return messages.some((m) => m.id === id)
  }
}
