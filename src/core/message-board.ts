/**
 * A workspace's message board (#85): its messages, their checks and limits, read marks, and what
 * `board messages` prints. Node-free plain TS: main's store keeps the boards, the renderer
 * answers `board post` and `board messages` with it, and both check what crosses IPC with it.
 */

/** What `board post --kind` takes (D5). */
export const POST_KINDS = ['plan', 'progress', 'done', 'warning'] as const
export type PostKind = (typeof POST_KINDS)[number]

/** Every message's kind (D2): `files` is Bikube's own list of changed files, `comment` the user's. */
export type MessageKind = PostKind | 'files' | 'comment'
const MESSAGE_KINDS: readonly MessageKind[] = [...POST_KINDS, 'files', 'comment']

/** Each kind as its pill and `board messages` name it (D2). */
export const KIND_LABELS: Record<MessageKind, string> = {
  plan: 'Plan',
  progress: 'Progress',
  done: 'Done',
  warning: 'Warning',
  files: 'Files',
  comment: 'Comment'
}

export type AuthorKind = 'card' | 'shell' | 'orchestrator' | 'user'
const AUTHOR_KINDS: readonly AuthorKind[] = ['card', 'shell', 'orchestrator', 'user']

/**
 * Who wrote a message (D2): a card, shell or the Orchestrator by its id and its title at posting,
 * or the user (no id, titled `You`).
 */
export interface MessageAuthor {
  kind: AuthorKind
  id?: string
  title: string
}

/** One message (D2). */
export interface BoardMessage {
  id: string
  workspaceId: string
  kind: MessageKind
  /** 1 to 2,000 characters after cleaning; '' only for kind `files`. */
  text: string
  /** 1 to 50 paths, each 1 to 1,024 characters, without duplicates; absent for none. */
  files?: string[]
  /** Kind `files` only: how many changed files didn't fit in the 50 (D6). */
  filesMore?: number
  author: MessageAuthor
  /** The author's branch at posting (D4); absent for the user and outside a repository. */
  branch?: string
  /** A user comment's addressed card or shell id (D10). */
  to?: string
  /** A comment's `to` is a shell, whose comments go 72 h after their `updatedAt` (D12). */
  toShell?: true
  /** A user reply's parent message id (D10). */
  replyTo?: string
  postedAt: number
  updatedAt: number
}

/** When an author became done or gone (D11), and when that last changed (`at`, for a merge). */
export interface AuthorClock {
  doneAt?: number
  goneAt?: number
  at: number
}

/** A workspace's board as main keeps it on disk (D14). */
export interface MessageBoard {
  version: 1
  messages: BoardMessage[]
  /** Deleted messages' ids with when they were deleted (D13). */
  tombstones: Record<string, number>
  authors: Record<string, AuthorClock>
  /** Each terminal's read mark (D8): the newest `updatedAt` it was shown. */
  readMarks: Record<string, number>
  /** When the user last saw the view on this machine (D16). */
  lastSeen?: number
}

/** A message with its replies, oldest first, as `board messages` prints it (D7). */
export type MessageThread = BoardMessage & { replies: BoardMessage[] }

export const MAX_BOARD_MESSAGES = 500
export const MAX_MESSAGE_TEXT = 2000
export const MAX_MESSAGE_FILES = 50
export const MAX_FILE_PATH = 1024
/** How many messages `board messages` prints without `--all-time` (D7). */
export const MESSAGES_SHOWN = 100
/** The longest author title, id or branch kept; anything longer is malformed. */
const MAX_NAME_LENGTH = 1024

export const NO_MESSAGES = 'No messages.'
export const NEW_MESSAGES_HEADER = "New on this workspace's message board since you last read it:"
export const POST_NEEDS_TEXT = 'board: post needs a text'
export const TEXT_TOO_LONG = 'board: text is over 2,000 characters'
export const TOO_MANY_FILES = 'board: at most 50 files'
export const PATH_TOO_LONG = 'board: a path is over 1,024 characters'

export const emptyMessageBoard = (): MessageBoard => ({
  version: 1,
  messages: [],
  tombstones: {},
  authors: {},
  readMarks: {}
})

// Every C0 and C1 control character but tab and newline (D2).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g

/** `text` without control characters other than newline and tab (a CR LF becomes LF), trimmed. */
export function cleanMessageText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(CONTROL, '').trim()
}

// Every C0 and C1 control character, tab and newline too: names print on one line.
// eslint-disable-next-line no-control-regex
const ANY_CONTROL = /[\u0000-\u001F\u007F-\u009F]/g

/** A title or branch without any control character, so it prints on its line and nothing more. */
const cleanName = (name: string): string => name.replace(ANY_CONTROL, '')

/** Whether `name` holds a control character (an id with one is malformed). */
const hasControl = (name: string): boolean => cleanName(name) !== name

const length = (text: string): number => Array.from(text).length

export const isPostKind = (value: unknown): value is PostKind =>
  typeof value === 'string' && (POST_KINDS as readonly string[]).includes(value)

/** A post as `board post` gives it: the kind as typed, the text and the `--file`s. */
export interface PostInput {
  kind?: string
  text: string
  files?: readonly string[]
}

export type CheckedPost =
  { ok: true; kind: PostKind; text: string; files: string[] } | { ok: false; error: string }

/**
 * `board post`'s checks (D5), run by the CLI, the renderer and main alike: a kind `board post`
 * takes (`progress` when none), at most 50 files, a text of 1 to 2,000 characters once cleaned,
 * and each path cleaned, empty ones dropped, at most 1,024 characters, duplicates removed in
 * order.
 */
export function checkPost(input: PostInput): CheckedPost {
  const kind = input.kind ?? 'progress'
  if (!isPostKind(kind)) return { ok: false, error: `board: unknown kind "${kind}"` }
  const given = input.files ?? []
  if (given.length > MAX_MESSAGE_FILES) return { ok: false, error: TOO_MANY_FILES }
  const text = cleanMessageText(input.text)
  if (!text) return { ok: false, error: POST_NEEDS_TEXT }
  if (length(text) > MAX_MESSAGE_TEXT) return { ok: false, error: TEXT_TOO_LONG }
  const files: string[] = []
  for (const path of given) {
    const cleaned = cleanMessageText(path)
    if (!cleaned) continue
    if (length(cleaned) > MAX_FILE_PATH) return { ok: false, error: PATH_TOO_LONG }
    if (!files.includes(cleaned)) files.push(cleaned)
  }
  return { ok: true, kind, text, files }
}

/** A post the renderer hands main for the calling terminal (D14): checked, with its author. */
export interface MessageDraft {
  kind: PostKind
  text: string
  files: string[]
  author: MessageAuthor
  branch?: string
}

/** What a post through main's store answers: the message as added, or the refusal. */
export type PostResult = { ok: true; message: BoardMessage } | { ok: false; error: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_NAME_LENGTH

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function parseAuthor(value: unknown): MessageAuthor | null {
  if (!isRecord(value)) return null
  const { kind, id } = value
  const title = typeof value.title === 'string' ? cleanName(value.title) : undefined
  if (!AUTHOR_KINDS.includes(kind as AuthorKind) || !isName(title)) return null
  if (kind === 'user') return id === undefined ? { kind, title } : null
  return isName(id) && !hasControl(id) ? { kind: kind as AuthorKind, id, title } : null
}

/**
 * A draft as the renderer sent it: a post `checkPost` takes unchanged, by a card, shell or the
 * Orchestrator with its id, an optional branch; null for anything else.
 */
export function parseMessageDraft(value: unknown): MessageDraft | null {
  if (!isRecord(value)) return null
  const { kind, text, files, branch } = value
  const author = parseAuthor(value.author)
  if (!author || author.kind === 'user') return null
  if (typeof text !== 'string' || !Array.isArray(files)) return null
  if (!files.every((f) => typeof f === 'string')) return null
  if (branch !== undefined && !isName(branch)) return null
  const checked = checkPost({ kind: typeof kind === 'string' ? kind : '', text, files })
  if (!checked.ok || checked.text !== text || checked.files.length !== files.length) return null
  return {
    kind: checked.kind,
    text,
    files: checked.files,
    author,
    ...(branch !== undefined && { branch })
  }
}

/**
 * A terminal's changed files as the renderer hands them to main (D6): 1 to 50 cleaned paths, how
 * many more, its author and branch.
 */
export interface FilesDraft {
  files: string[]
  more: number
  author: MessageAuthor
  branch?: string
}

/**
 * The paths of a files report cleaned as a post's (control characters removed, empty ones
 * dropped, duplicates removed in order); null when one is over 1,024 characters.
 */
export function cleanFilePaths(paths: readonly string[]): string[] | null {
  const files: string[] = []
  for (const path of paths) {
    const cleaned = cleanMessageText(path)
    if (!cleaned) continue
    if (length(cleaned) > MAX_FILE_PATH) return null
    if (!files.includes(cleaned)) files.push(cleaned)
  }
  return files
}

/** A files draft as the renderer sent it, unchanged by cleaning; null for anything else. */
export function parseFilesDraft(value: unknown): FilesDraft | null {
  if (!isRecord(value)) return null
  const { files, more, branch } = value
  const author = parseAuthor(value.author)
  if (!author || author.kind === 'user' || !isTime(more)) return null
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_MESSAGE_FILES) return null
  if (!files.every((f) => typeof f === 'string')) return null
  if (branch !== undefined && !isName(branch)) return null
  const cleaned = cleanFilePaths(files as string[])
  if (!cleaned || cleaned.length !== files.length || cleaned.some((f, i) => f !== files[i])) {
    return null
  }
  return { files: cleaned, more, author, ...(branch !== undefined && { branch }) }
}

/** The author's one `files` message on `board` (D6), if it has one. */
export const filesMessageOf = (board: MessageBoard, authorId: string): BoardMessage | undefined =>
  board.messages.find((m) => m.kind === 'files' && m.author.id === authorId)

/**
 * The author's `files` message after a report (D6): a new one when it has none, else the one it
 * has with its files, `filesMore` and `updatedAt` replaced (its id and `postedAt` kept). Undefined
 * when the report lists what it already does, so nothing changes.
 */
export function rollFilesMessage(
  existing: BoardMessage | undefined,
  workspaceId: string,
  id: string,
  at: number,
  draft: FilesDraft
): BoardMessage | undefined {
  const more = draft.more > 0 ? { filesMore: draft.more } : {}
  if (existing) {
    const same =
      (existing.filesMore ?? 0) === draft.more &&
      existing.files?.length === draft.files.length &&
      existing.files.every((f, i) => f === draft.files[i])
    if (same) return undefined
    const rolled: BoardMessage = { ...existing, files: draft.files, ...more, updatedAt: at }
    if (draft.more === 0) delete rolled.filesMore
    return rolled
  }
  return {
    id,
    workspaceId,
    kind: 'files',
    text: '',
    files: draft.files,
    ...more,
    author: draft.author,
    ...(draft.branch !== undefined && { branch: draft.branch }),
    postedAt: at,
    updatedAt: at
  }
}

/** A stamp after every message's `updatedAt` and every read mark, and never before `now`. */
export function nextStamp(board: MessageBoard, now: number): number {
  let stamp = now
  for (const m of board.messages) stamp = Math.max(stamp, m.updatedAt + 1)
  for (const mark of Object.values(board.readMarks)) stamp = Math.max(stamp, mark + 1)
  return stamp
}

/** The message a draft makes, posted at `at`. */
export function newMessage(
  workspaceId: string,
  id: string,
  at: number,
  draft: MessageDraft
): BoardMessage {
  return {
    id,
    workspaceId,
    kind: draft.kind,
    text: draft.text,
    ...(draft.files.length > 0 && { files: draft.files }),
    author: draft.author,
    ...(draft.branch !== undefined && { branch: draft.branch }),
    postedAt: at,
    updatedAt: at
  }
}

/** A user comment (D10): to everyone, or to one card or shell, or a reply under a message. */
export function userComment(
  workspaceId: string,
  id: string,
  at: number,
  text: string,
  options: { to?: string; toShell?: boolean; replyTo?: string } = {}
): BoardMessage | null {
  const cleaned = cleanMessageText(text)
  if (!cleaned || length(cleaned) > MAX_MESSAGE_TEXT) return null
  return {
    id,
    workspaceId,
    kind: 'comment',
    text: cleaned,
    author: { kind: 'user', title: 'You' },
    ...(options.to !== undefined && { to: options.to }),
    ...(options.to !== undefined && options.toShell === true && { toShell: true as const }),
    ...(options.replyTo !== undefined && { replyTo: options.replyTo }),
    postedAt: at,
    updatedAt: at
  }
}

/** A user comment or reply as the view sends it (D10): its text, and whom or what it answers. */
export interface CommentDraft {
  text: string
  /** A card or shell of the workspace, by id; absent for everyone. */
  to?: string
  /** The message it replies under, by id. */
  replyTo?: string
}

export const COMMENT_INVALID = 'not a valid comment'
export const COMMENT_TARGET_GONE = 'the card or shell it is for is gone'
export const REPLY_PARENT_GONE = 'the message it replies to is gone'

export type CheckedComment = { ok: true; draft: CommentDraft } | { ok: false; error: string }

/**
 * A comment from the view checked against `board` (D10): a text of 1 to 2,000 characters once
 * cleaned, at most one of `to` (one of `targets`, the workspace's cards and named shells) and
 * `replyTo` (a message on the board that is no reply itself). The draft carries the cleaned text.
 */
export function checkComment(
  board: MessageBoard,
  value: unknown,
  targets: readonly string[]
): CheckedComment {
  const invalid = { ok: false as const, error: COMMENT_INVALID }
  if (!isRecord(value) || typeof value.text !== 'string') return invalid
  const { to, replyTo } = value
  if ((to !== undefined && !isName(to)) || (replyTo !== undefined && !isName(replyTo))) {
    return invalid
  }
  if (to !== undefined && replyTo !== undefined) return invalid
  const text = cleanMessageText(value.text)
  if (!text || length(text) > MAX_MESSAGE_TEXT) return invalid
  if (to !== undefined && !targets.includes(to)) return { ok: false, error: COMMENT_TARGET_GONE }
  if (
    replyTo !== undefined &&
    !board.messages.some((m) => m.id === replyTo && m.replyTo === undefined)
  ) {
    return { ok: false, error: REPLY_PARENT_GONE }
  }
  return {
    ok: true,
    draft: { text, ...(to !== undefined && { to }), ...(replyTo !== undefined && { replyTo }) }
  }
}

const newestFirst = (a: BoardMessage, b: BoardMessage): number =>
  b.updatedAt - a.updatedAt || b.postedAt - a.postedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** `messages` without `id` and the replies to it. */
const withoutMessage = (messages: BoardMessage[], id: string): BoardMessage[] =>
  messages.filter((m) => m.id !== id && m.replyTo !== id)

/**
 * `board` with `message` added (D3): while it holds over 500 messages, the oldest by `updatedAt`
 * (replies count) goes, its replies with it.
 */
export function addMessage(board: MessageBoard, message: BoardMessage): MessageBoard {
  let messages = [...board.messages.filter((m) => m.id !== message.id), message]
  while (messages.length > MAX_BOARD_MESSAGES) {
    const oldest = messages.reduce((a, b) => (newestFirst(a, b) > 0 ? a : b))
    messages = withoutMessage(messages, oldest.id)
  }
  return { ...board, messages }
}

/**
 * A message's group in the view (D18) and what Delete all takes (D13): its author's id, or '' for
 * the user, who has none.
 */
export const messageAuthorKey = (author: MessageAuthor): string =>
  author.kind === 'user' ? '' : (author.id ?? '')

/**
 * `board` without the messages `doomed` picks and their replies, each removed id remembered as a
 * tombstone at `at` (D13); `board` itself when it picks none.
 */
function withoutMessages(
  board: MessageBoard,
  doomed: (m: BoardMessage) => boolean,
  at: number
): MessageBoard {
  const gone = new Set(board.messages.filter(doomed).map((m) => m.id))
  if (gone.size === 0) return board
  for (const m of board.messages) if (m.replyTo !== undefined && gone.has(m.replyTo)) gone.add(m.id)
  const tombstones = { ...board.tombstones }
  for (const id of gone) tombstones[id] = at
  return { ...board, messages: board.messages.filter((m) => !gone.has(m.id)), tombstones }
}

/** Delete on one message (D13): it and its replies. */
export const deleteMessage = (board: MessageBoard, id: string, at: number): MessageBoard =>
  withoutMessages(board, (m) => m.id === id, at)

/**
 * Delete all on an author's group (D13): its messages (for the user, `''`, its comments; its
 * replies show under their message, not in its group) and their replies.
 */
export const deleteAuthorMessages = (
  board: MessageBoard,
  authorKey: string,
  at: number
): MessageBoard =>
  withoutMessages(
    board,
    (m) => m.replyTo === undefined && messageAuthorKey(m.author) === authorKey,
    at
  )

/** Clear board (D13): every message. */
export const clearMessages = (board: MessageBoard, at: number): MessageBoard =>
  withoutMessages(board, () => true, at)

/**
 * The user saw the view at `now` (D16): `lastSeen` at `now`, or at the newest message when a
 * stamp put it later, so nothing shown counts as new.
 */
export function markSeen(board: MessageBoard, now: number): MessageBoard {
  let seen = now
  for (const m of board.messages) seen = Math.max(seen, m.updatedAt)
  return { ...board, lastSeen: seen }
}

/** The toolbar badge's count (D16): agents' messages updated after `lastSeen`. */
export const unseenCount = (board: MessageBoard): number =>
  board.messages.filter((m) => m.author.kind !== 'user' && m.updatedAt > (board.lastSeen ?? 0))
    .length

/**
 * Marks `terminalId` as having read the whole board (D7, D8): its mark becomes the newest
 * `updatedAt` on it (0 on an empty board), never earlier than before. Answers with the mark it had.
 */
export function markRead(
  board: MessageBoard,
  terminalId: string
): { board: MessageBoard; since: number | undefined } {
  const since = board.readMarks[terminalId]
  let mark = since ?? 0
  for (const m of board.messages) mark = Math.max(mark, m.updatedAt)
  return { board: { ...board, readMarks: { ...board.readMarks, [terminalId]: mark } }, since }
}

export interface SelectOptions {
  /** `--all`: the caller's own messages without replies and comments to others too. */
  all?: boolean
  /** `--all-time`: every message, not the newest 100. */
  allTime?: boolean
  /** `--new`: only what is newer than this read mark (a message or one of its replies). */
  since?: number
}

/** What `board messages` prints: comments to the caller first, then the rest, newest first. */
export interface MessageSelection {
  forYou: MessageThread[]
  list: MessageThread[]
}

/**
 * The messages `board messages` prints for the terminal `callerId` (D7): by default other
 * authors' messages, the caller's own that have user replies, and the user's comments to
 * everyone or to the caller; `--all` everything. A comment to the caller goes under `forYou`.
 * Replies go under their message, oldest first. Newest first, at most the newest 100 unless
 * `allTime`; with `since`, only those whose `updatedAt` or a reply's is after it (D8).
 */
export function selectMessages(
  board: MessageBoard,
  callerId: string,
  options: SelectOptions
): MessageSelection {
  const replies = new Map<string, BoardMessage[]>()
  for (const m of board.messages) {
    if (m.replyTo === undefined) continue
    replies.set(m.replyTo, [...(replies.get(m.replyTo) ?? []), m])
  }
  const threads: MessageThread[] = []
  for (const m of board.messages) {
    if (m.replyTo !== undefined) continue
    const own = replies.get(m.id) ?? []
    const thread = {
      ...m,
      replies: [...own].sort((a, b) => a.postedAt - b.postedAt || a.updatedAt - b.updatedAt)
    }
    if (!options.all && !shownByDefault(thread, callerId)) continue
    const since = options.since
    if (since !== undefined && m.updatedAt <= since && !own.some((r) => r.updatedAt > since)) {
      continue
    }
    threads.push(thread)
  }
  threads.sort(newestFirst)
  const kept = options.allTime ? threads : threads.slice(0, MESSAGES_SHOWN)
  const forYou = kept.filter((t) => isComment(t) && t.to === callerId)
  return { forYou, list: kept.filter((t) => !forYou.includes(t)) }
}

const isComment = (m: BoardMessage): boolean => m.author.kind === 'user'

/** D7's default: another author's message, one's own with replies, a comment to all or to it. */
function shownByDefault(thread: MessageThread, callerId: string): boolean {
  if (isComment(thread)) return thread.to === undefined || thread.to === callerId
  if (thread.author.id !== callerId) return true
  return thread.replies.some(isComment)
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** `ms` as local `YYYY-MM-DD HH:MM` (D7). */
export function formatStamp(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export interface FormatOptions {
  format: 'text' | 'json'
  /** `--new` (D8): its header first, and nothing at all when nothing is new. */
  newOnly?: boolean
  stamp?: (ms: number) => string
}

/** Every line of `text` after the first indented by `indent`. */
const indented = (text: string, indent: string): string =>
  text
    .split('\n')
    .map((line) => `${indent}${line}`)
    .join('\n')

/** One message's block (D7), without a trailing newline. */
function formatThread(thread: MessageThread, stamp: (ms: number) => string): string {
  // Cleaned again as printed (D2): what reaches a terminal or Claude's context holds no escapes.
  const text = (value: string): string => value.replace(/\r\n/g, '\n').replace(CONTROL, '')
  const { author } = thread
  const about = [
    [author.kind, author.id]
      .filter((part) => part !== undefined)
      .map(cleanName)
      .join(' '),
    ...(thread.branch !== undefined ? [`branch ${cleanName(thread.branch)}`] : [])
  ].join(', ')
  const lines = [
    `[${stamp(thread.updatedAt)}] ${KIND_LABELS[thread.kind]} · ${cleanName(author.title)} (${about})`
  ]
  if (thread.text) lines.push(indented(text(thread.text), '  '))
  if (thread.files?.length) {
    const more = thread.filesMore ? ` (+${thread.filesMore} more)` : ''
    lines.push(`  Files: ${thread.files.map(cleanName).join(', ')}${more}`)
  }
  for (const reply of thread.replies) {
    const [first, ...rest] = text(reply.text).split('\n')
    lines.push(`  ↳ ${cleanName(reply.author.title)} (${stamp(reply.postedAt)}): ${first}`)
    for (const line of rest) lines.push(`    ${line}`)
  }
  return lines.join('\n')
}

/**
 * What `board messages` prints (D7, D8): each block followed by a blank line, comments to the
 * caller first under `For you:`, `No messages.` for none; with `newOnly` its header first and
 * nothing for none. JSON is `{ "messages": [...] }` in the same order, each with its `replies`.
 */
export function formatMessages(selection: MessageSelection, options: FormatOptions): string {
  const threads = [...selection.forYou, ...selection.list]
  if (options.format === 'json') {
    return `${JSON.stringify({ messages: threads }, null, 2)}\n`
  }
  if (threads.length === 0) return options.newOnly ? '' : `${NO_MESSAGES}\n`
  const stamp = options.stamp ?? formatStamp
  const parts: string[] = []
  if (options.newOnly) parts.push(`${NEW_MESSAGES_HEADER}\n`)
  if (selection.forYou.length > 0) parts.push('For you:\n')
  for (const thread of threads) parts.push(`${formatThread(thread, stamp)}\n\n`)
  return parts.join('').replace(/\n\n$/, '\n')
}

/**
 * A saved, sent or synced message checked for shape (D2), its text, files, author's title and
 * branch cleaned of control characters as a post's are (a file in the Sync folder is anyone's);
 * null for anything else, ids holding a control character included.
 */
export function parseBoardMessage(value: unknown): BoardMessage | null {
  if (!isRecord(value)) return null
  const { id, workspaceId, kind, files, filesMore, to, toShell, replyTo, postedAt, updatedAt } =
    value
  const author = parseAuthor(value.author)
  if (!isName(id) || !isName(workspaceId) || !author) return null
  if (hasControl(id) || hasControl(workspaceId)) return null
  if (!MESSAGE_KINDS.includes(kind as MessageKind) || typeof value.text !== 'string') return null
  const text = cleanMessageText(value.text)
  if (length(text) > MAX_MESSAGE_TEXT || (!text && kind !== 'files')) return null
  if (!isTime(postedAt) || !isTime(updatedAt)) return null
  let cleanedFiles: string[] | undefined
  if (files !== undefined) {
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_MESSAGE_FILES) return null
    if (!files.every((f) => typeof f === 'string')) return null
    const cleaned = cleanFilePaths(files as string[])
    if (!cleaned) return null
    if (cleaned.length > 0) cleanedFiles = cleaned
  }
  // A Files message is its files: one left with none after cleaning says nothing (D6).
  if (kind === 'files' && cleanedFiles === undefined) return null
  if (filesMore !== undefined && (kind !== 'files' || !isTime(filesMore))) return null
  const branch = typeof value.branch === 'string' ? cleanName(value.branch) : value.branch
  for (const name of [branch, to, replyTo]) if (name !== undefined && !isName(name)) return null
  for (const name of [to, replyTo])
    if (name !== undefined && hasControl(name as string)) return null
  if (toShell !== undefined && (toShell !== true || to === undefined || kind !== 'comment')) {
    return null
  }
  return {
    id,
    workspaceId,
    kind: kind as MessageKind,
    text,
    ...(cleanedFiles !== undefined && { files: cleanedFiles }),
    ...(filesMore !== undefined && { filesMore }),
    author,
    ...(branch !== undefined && { branch: branch as string }),
    ...(to !== undefined && { to: to as string }),
    ...(toShell === true && { toShell: true as const }),
    ...(replyTo !== undefined && { replyTo: replyTo as string }),
    postedAt,
    updatedAt
  }
}

/** The entries of `value` whose values `check` keeps. */
function recordOf<T>(value: unknown, check: (v: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {}
  if (!isRecord(value)) return out
  for (const [key, entry] of Object.entries(value)) {
    const checked = check(entry)
    if (checked !== null) out[key] = checked
  }
  return out
}

function parseClock(value: unknown): AuthorClock | null {
  if (!isRecord(value) || !isTime(value.at)) return null
  const { doneAt, goneAt } = value
  if ((doneAt !== undefined && !isTime(doneAt)) || (goneAt !== undefined && !isTime(goneAt))) {
    return null
  }
  return {
    ...(doneAt !== undefined && { doneAt: doneAt as number }),
    ...(goneAt !== undefined && { goneAt: goneAt as number }),
    at: value.at
  }
}

/**
 * A board file's content (D14): version 1, its malformed messages and entries dropped; null for
 * anything that isn't a board at all.
 */
export function parseMessageBoard(value: unknown): MessageBoard | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.messages)) return null
  const messages = value.messages
    .map(parseBoardMessage)
    .filter((m): m is BoardMessage => m !== null)
  const time = (v: unknown): number | null => (isTime(v) ? v : null)
  return {
    version: 1,
    messages,
    tombstones: recordOf(value.tombstones, time),
    authors: recordOf(value.authors, parseClock),
    readMarks: recordOf(value.readMarks, time),
    ...(isTime(value.lastSeen) && { lastSeen: value.lastSeen })
  }
}

/** How long a done or gone author's messages, and a shell's, stay on the board (D12: 72 h). */
export const MESSAGES_EXPIRY_MS = 72 * 3_600_000

/**
 * A change to an author's clock (D11): done or not any more, gone (deleted or removed), or
 * returned: a card or shell its workspace holds again after it was taken as gone (a synced
 * message arrived before the card it came from, #85 D15).
 */
export type AuthorClockChange = { done: boolean } | { gone: true } | { returned: true }

/** A clock change as the renderer sent it; null for anything else. */
export function parseAuthorClockChange(value: unknown): AuthorClockChange | null {
  if (!isRecord(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 1) return null
  if (typeof value.done === 'boolean') return { done: value.done }
  if (value.gone === true) return { gone: true }
  if (value.returned === true) return { returned: true }
  return null
}

/**
 * `board` with `authorId`'s clock changed at `now` (D11): `doneAt` set when it becomes done (kept
 * while it stays done), cleared when it stops being done; `goneAt` set once; `at` the time of the
 * last change. `board` itself when nothing changes (a clock not done stays absent on `done: false`).
 */
export function setAuthorClock(
  board: MessageBoard,
  authorId: string,
  change: AuthorClockChange,
  now: number
): MessageBoard {
  const clock = board.authors[authorId]
  let next: AuthorClock
  if ('gone' in change) {
    if (clock?.goneAt !== undefined) return board
    next = { ...clock, goneAt: now, at: now }
  } else if ('returned' in change) {
    if (clock?.goneAt === undefined) return board
    next = { ...clock, at: now }
    delete next.goneAt
  } else if (change.done) {
    if (clock?.doneAt !== undefined) return board
    next = { ...clock, doneAt: now, at: now }
  } else {
    if (clock?.doneAt === undefined) return board
    next = { ...clock, at: now }
    delete next.doneAt
  }
  return { ...board, authors: { ...board.authors, [authorId]: next } }
}

/** When `clock` makes its author's messages go: `doneAt` or `goneAt`, the earlier; none without. */
function clockStart(clock: AuthorClock | undefined): number | undefined {
  const times = [clock?.doneAt, clock?.goneAt].filter((t): t is number => t !== undefined)
  return times.length > 0 ? Math.min(...times) : undefined
}

/**
 * When a top-level message's 72 h start (D12): a card's at its author's clock, a comment to a
 * terminal at that terminal's clock, a shell's, a temporary shell's and the Orchestrator's at its
 * `updatedAt`, a comment to everyone at its posting; undefined while its clock isn't running.
 */
function expiryStart(board: MessageBoard, m: BoardMessage): number | undefined {
  if (m.author.kind === 'card') return clockStart(board.authors[m.author.id ?? ''])
  if (m.author.kind === 'user') {
    if (m.to === undefined) return m.postedAt
    return m.toShell ? m.updatedAt : clockStart(board.authors[m.to])
  }
  return m.updatedAt
}

/**
 * `board` with what is over `expiryMs` old removed at `now` (D8, D12, D13): messages whose clock
 * started more than `expiryMs` ago, with their replies; tombstones older than that; and the
 * clocks and read marks of terminals gone longer than that. `board` itself when nothing goes.
 * Expired messages leave no tombstone: every machine expires them from the same clocks.
 */
export function expireBoard(
  board: MessageBoard,
  now: number,
  expiryMs: number = MESSAGES_EXPIRY_MS
): MessageBoard {
  const over = (start: number | undefined): boolean => start !== undefined && now - start > expiryMs
  const gone = new Set(
    board.messages
      .filter((m) => m.replyTo === undefined && over(expiryStart(board, m)))
      .map((m) => m.id)
  )
  const messages = board.messages.filter(
    (m) => !gone.has(m.id) && !(m.replyTo !== undefined && gone.has(m.replyTo))
  )
  const keep = <T>(
    record: Record<string, T>,
    drop: (key: string, value: T) => boolean
  ): Record<string, T> => {
    const kept = Object.entries(record).filter(([key, value]) => !drop(key, value))
    return kept.length === Object.keys(record).length ? record : Object.fromEntries(kept)
  }
  const goneLong = (id: string): boolean => over(board.authors[id]?.goneAt)
  const tombstones = keep(board.tombstones, (_, at) => over(at))
  // D8: a read mark goes 72 h after its terminal is gone; a done card keeps its own, so it never
  // gets the whole board again.
  const readMarks = keep(board.readMarks, (id) => goneLong(id))
  const authors = keep(board.authors, (id) => goneLong(id))
  if (
    messages.length === board.messages.length &&
    tombstones === board.tombstones &&
    readMarks === board.readMarks &&
    authors === board.authors
  ) {
    return board
  }
  return { ...board, messages, tombstones, readMarks, authors }
}

/**
 * The next time after `now` at which `expireBoard` would remove something from `board`, for a
 * cleanup timer; undefined when nothing on it is counting down.
 */
export function nextExpiry(
  board: MessageBoard,
  now: number,
  expiryMs: number = MESSAGES_EXPIRY_MS
): number | undefined {
  const starts: number[] = []
  for (const m of board.messages) {
    if (m.replyTo !== undefined) continue
    const start = expiryStart(board, m)
    if (start !== undefined) starts.push(start)
  }
  starts.push(...Object.values(board.tombstones))
  for (const clock of Object.values(board.authors)) {
    if (clock.goneAt !== undefined) starts.push(clock.goneAt)
  }
  const times = starts.map((start) => start + expiryMs + 1).filter((t) => t > now)
  return times.length > 0 ? Math.min(...times) : undefined
}
