import { describe, expect, it } from 'vitest'
import {
  addMessage,
  expireBoard,
  nextExpiry,
  parseAuthorClockChange,
  setAuthorClock,
  clearMessages,
  deleteAuthorMessages,
  deleteMessage,
  markSeen,
  messageAuthorKey,
  unseenCount,
  checkComment,
  checkPost,
  cleanMessageText,
  COMMENT_INVALID,
  COMMENT_TARGET_GONE,
  REPLY_PARENT_GONE,
  emptyMessageBoard,
  formatMessages,
  formatStamp,
  markRead,
  MAX_BOARD_MESSAGES,
  newMessage,
  NEW_MESSAGES_HEADER,
  nextStamp,
  parseMessageBoard,
  parseMessageDraft,
  selectMessages,
  type BoardMessage,
  type MessageAuthor,
  type MessageBoard
} from './message-board'

// The workspace message board's Node-free core (#85 D2–D5, D7, D8, D14).

const card = (id: string, title = id.toUpperCase()): MessageAuthor => ({
  kind: 'card' as const,
  id,
  title
})
const you = { kind: 'user' as const, title: 'You' }

let ids = 0
function message(over: Partial<BoardMessage> = {}): BoardMessage {
  const at = over.updatedAt ?? over.postedAt ?? 1000
  return {
    id: `m${++ids}`,
    workspaceId: 'w1',
    kind: 'progress',
    text: 'text',
    author: card('a'),
    postedAt: at,
    updatedAt: at,
    ...over
  }
}

const boardWith = (...messages: BoardMessage[]): MessageBoard => ({
  ...emptyMessageBoard(),
  messages
})

/** The stamp the tests print: the ms as they are, so blocks read the same in any time zone. */
const stamp = (ms: number): string => `T${ms}`

describe('checkPost (D2, D5)', () => {
  it('takes a kind, a text and files, progress by default', () => {
    expect(checkPost({ text: 'Add login' })).toEqual({
      ok: true,
      kind: 'progress',
      text: 'Add login',
      files: []
    })
    expect(
      checkPost({ kind: 'plan', text: ' Add login\n', files: ['src/a.ts', 'src/b.ts'] })
    ).toEqual({ ok: true, kind: 'plan', text: 'Add login', files: ['src/a.ts', 'src/b.ts'] })
  })

  it('refuses an empty text, one over 2,000 characters, an unknown kind and 51 files (AC2)', () => {
    expect(checkPost({ text: '' })).toEqual({ ok: false, error: 'board: post needs a text' })
    expect(checkPost({ text: ' \n\t ' })).toEqual({ ok: false, error: 'board: post needs a text' })
    expect(checkPost({ text: 'x'.repeat(2001) })).toEqual({
      ok: false,
      error: 'board: text is over 2,000 characters'
    })
    expect(checkPost({ text: 'x'.repeat(2000) }).ok).toBe(true)
    // Counted in characters, not UTF-16 units.
    expect(checkPost({ text: '😀'.repeat(2000) }).ok).toBe(true)
    expect(checkPost({ kind: 'big', text: 'x' })).toEqual({
      ok: false,
      error: 'board: unknown kind "big"'
    })
    expect(checkPost({ kind: 'files', text: 'x' })).toEqual({
      ok: false,
      error: 'board: unknown kind "files"'
    })
    const files = Array.from({ length: 51 }, (_, i) => `f${i}`)
    expect(checkPost({ text: 'x', files })).toEqual({ ok: false, error: 'board: at most 50 files' })
    expect(checkPost({ text: 'x', files: files.slice(0, 50) }).ok).toBe(true)
  })

  it('removes control characters but newline and tab, and duplicate paths in order', () => {
    expect(cleanMessageText('a\u001b[31mb\r\nc\td\u0007')).toBe('a[31mb\nc\td')
    expect(checkPost({ text: 'x', files: ['b', 'a\u0000', 'b', ' a', '', 'c'] })).toMatchObject({
      files: ['b', 'a', 'c']
    })
    expect(checkPost({ text: 'x', files: ['p'.repeat(1025)] })).toEqual({
      ok: false,
      error: 'board: a path is over 1,024 characters'
    })
  })
})

describe('parseMessageDraft', () => {
  it('takes a terminal author with a checked post, nothing else', () => {
    const draft = { kind: 'plan', text: 'x', files: ['a'], author: card('a'), branch: 'main' }
    expect(parseMessageDraft(draft)).toEqual(draft)
    expect(parseMessageDraft({ ...draft, author: you })).toBeNull()
    expect(parseMessageDraft({ ...draft, kind: 'files' })).toBeNull()
    expect(parseMessageDraft({ ...draft, text: '' })).toBeNull()
    expect(parseMessageDraft({ ...draft, author: { kind: 'card', title: 'A' } })).toBeNull()
    expect(parseMessageDraft({ ...draft, branch: 3 })).toBeNull()
    expect(parseMessageDraft(null)).toBeNull()
  })
})

describe('addMessage (D3, AC15)', () => {
  it('keeps the newest 500 by updatedAt, the oldest going with its replies', () => {
    let board = emptyMessageBoard()
    for (let i = 0; i < MAX_BOARD_MESSAGES; i++) {
      board = addMessage(board, message({ id: `n${i}`, updatedAt: 10 + i }))
    }
    expect(board.messages).toHaveLength(500)
    board = addMessage(board, message({ id: 'new', updatedAt: 10_000 }))
    expect(board.messages).toHaveLength(500)
    expect(board.messages.some((m) => m.id === 'n0')).toBe(false)
    expect(board.messages.some((m) => m.id === 'new')).toBe(true)

    // A reply counts, and the parent that goes takes its replies.
    board = addMessage(
      board,
      message({ id: 'r', kind: 'comment', author: you, replyTo: 'n1', updatedAt: 20_000 })
    )
    expect(board.messages.some((m) => m.id === 'n1')).toBe(false)
    expect(board.messages.some((m) => m.id === 'r')).toBe(false)
    expect(board.messages.length).toBeLessThanOrEqual(500)
  })
})

describe('nextStamp and newMessage', () => {
  it('stamps after every message and read mark, so a mark never hides a later post', () => {
    const board = { ...boardWith(message({ updatedAt: 5000 })), readMarks: { t: 7000 } }
    expect(nextStamp(board, 1000)).toBe(7001)
    expect(nextStamp(board, 9000)).toBe(9000)
    expect(nextStamp(emptyMessageBoard(), 42)).toBe(42)
  })

  it('makes a message from a draft', () => {
    const made = newMessage('w1', 'id1', 50, {
      kind: 'plan',
      text: 'x',
      files: [],
      author: card('a'),
      branch: 'main'
    })
    expect(made).toEqual({
      id: 'id1',
      workspaceId: 'w1',
      kind: 'plan',
      text: 'x',
      author: card('a'),
      branch: 'main',
      postedAt: 50,
      updatedAt: 50
    })
  })
})

describe('selectMessages (D7, D8)', () => {
  const a1 = message({ id: 'a1', author: card('a'), updatedAt: 100 })
  const b1 = message({ id: 'b1', author: card('b'), updatedAt: 200 })
  const toAll = message({ id: 'c1', kind: 'comment', author: you, updatedAt: 300 })
  const toB = message({ id: 'c2', kind: 'comment', author: you, to: 'b', updatedAt: 400 })
  const replyA = message({ id: 'r1', kind: 'comment', author: you, replyTo: 'a1', updatedAt: 500 })
  const board = boardWith(a1, b1, toAll, toB)

  it("shows others' messages and comments to everyone, newest first; --all adds the caller's", () => {
    const shown = selectMessages(board, 'a', {})
    expect(shown.forYou.map((m) => m.id)).toEqual([])
    expect(shown.list.map((m) => m.id)).toEqual(['c1', 'b1'])
    expect(selectMessages(board, 'a', { all: true }).list.map((m) => m.id)).toEqual([
      'c2',
      'c1',
      'b1',
      'a1'
    ])
  })

  it('puts a comment to the caller first, and its own messages with replies in the list', () => {
    const replied = boardWith(a1, b1, toAll, toB, replyA)
    const forB = selectMessages(replied, 'b', {})
    expect(forB.forYou.map((m) => m.id)).toEqual(['c2'])
    expect(forB.list.map((m) => m.id)).toEqual(['c1', 'a1'])
    expect(forB.list[1].replies.map((m) => m.id)).toEqual(['r1'])
    const forA = selectMessages(replied, 'a', {})
    expect(forA.list.map((m) => m.id)).toEqual(['c1', 'b1', 'a1'])
  })

  it('prints the newest 100 unless all time (AC15)', () => {
    const many = boardWith(
      ...Array.from({ length: 500 }, (_, i) =>
        message({ id: `x${i}`, author: card('b'), updatedAt: i + 1 })
      )
    )
    const shown = selectMessages(many, 'a', {})
    expect(shown.list).toHaveLength(100)
    expect(shown.list[0].id).toBe('x499')
    expect(selectMessages(many, 'a', { allTime: true }).list).toHaveLength(500)
  })

  it('keeps only what is newer than the mark, a reply making its message new (AC4)', () => {
    const replied = boardWith(a1, b1, toAll, toB, replyA)
    expect(selectMessages(replied, 'b', { since: 300 }).list.map((m) => m.id)).toEqual(['a1'])
    expect(selectMessages(replied, 'b', { since: 300 }).forYou.map((m) => m.id)).toEqual(['c2'])
    expect(selectMessages(replied, 'b', { since: 500 })).toEqual({ forYou: [], list: [] })
  })
})

describe('markRead (D8)', () => {
  it('marks the newest updatedAt and answers with the mark before', () => {
    const board = boardWith(message({ updatedAt: 100 }), message({ updatedAt: 300 }))
    const first = markRead(board, 't')
    expect(first.since).toBeUndefined()
    expect(first.board.readMarks).toEqual({ t: 300 })
    const second = markRead(first.board, 't')
    expect(second.since).toBe(300)
    expect(markRead(emptyMessageBoard(), 't').board.readMarks).toEqual({ t: 0 })
  })
})

describe('formatMessages (D7, D8)', () => {
  const plan = message({
    id: 'p',
    kind: 'plan',
    text: 'Add login\nthen tests',
    files: ['src/a.ts', 'src/b.ts'],
    filesMore: 3,
    author: { kind: 'card', id: 'card-a', title: 'A' },
    branch: 'main',
    updatedAt: 100
  })
  const reply = message({
    id: 'r',
    kind: 'comment',
    text: 'Looks good',
    author: you,
    replyTo: 'p',
    updatedAt: 200
  })
  const shell = message({
    id: 's',
    text: 'up',
    author: { kind: 'shell', id: 'sh1', title: 'Terminal 1' },
    updatedAt: 50
  })

  it('prints each block with its header, text, files and replies', () => {
    const text = formatMessages(
      {
        forYou: [],
        list: [
          { ...plan, replies: [reply] },
          { ...shell, replies: [] }
        ]
      },
      { format: 'text', stamp }
    )
    expect(text).toBe(
      [
        '[T100] Plan · A (card card-a, branch main)',
        '  Add login',
        '  then tests',
        '  Files: src/a.ts, src/b.ts (+3 more)',
        '  ↳ You (T200): Looks good',
        '',
        '[T50] Progress · Terminal 1 (shell sh1)',
        '  up',
        ''
      ].join('\n')
    )
  })

  it('prints a comment to the caller under For you: first', () => {
    const comment = message({
      id: 'c',
      kind: 'comment',
      text: 'Wait',
      author: you,
      to: 'b',
      updatedAt: 9
    })
    const text = formatMessages(
      { forYou: [{ ...comment, replies: [] }], list: [{ ...shell, replies: [] }] },
      { format: 'text', stamp }
    )
    expect(text).toBe(
      [
        'For you:',
        '[T9] Comment · You (user)',
        '  Wait',
        '',
        '[T50] Progress · Terminal 1 (shell sh1)',
        '  up',
        ''
      ].join('\n')
    )
  })

  it('prints No messages. for none, and nothing at all for --new', () => {
    const none = { forYou: [], list: [] }
    expect(formatMessages(none, { format: 'text', stamp })).toBe('No messages.\n')
    expect(formatMessages(none, { format: 'json', stamp })).toBe('{\n  "messages": []\n}\n')
    expect(formatMessages(none, { format: 'text', stamp, newOnly: true })).toBe('')
  })

  it('puts the --new header first', () => {
    const text = formatMessages(
      { forYou: [], list: [{ ...shell, replies: [] }] },
      { format: 'text', stamp, newOnly: true }
    )
    expect(text.split('\n')[0]).toBe(NEW_MESSAGES_HEADER)
    expect(NEW_MESSAGES_HEADER).toBe(
      "New on this workspace's message board since you last read it:"
    )
  })

  it('prints JSON with replies nested, in the same order', () => {
    const json = JSON.parse(
      formatMessages(
        { forYou: [], list: [{ ...plan, replies: [reply] }] },
        { format: 'json', stamp }
      )
    )
    expect(json.messages).toHaveLength(1)
    expect(json.messages[0]).toMatchObject({ id: 'p', kind: 'plan', author: { title: 'A' } })
    expect(json.messages[0].replies.map((m: BoardMessage) => m.id)).toEqual(['r'])
  })

  it('stamps local time as YYYY-MM-DD HH:MM', () => {
    const at = new Date(2026, 0, 5, 9, 7).getTime()
    expect(formatStamp(at)).toBe('2026-01-05 09:07')
  })
})

describe('comments and replies in board messages (D7, D10, AC8)', () => {
  const a1 = message({ id: 'a1', text: 'Login form', author: card('a', 'A'), updatedAt: 100 })
  const b1 = message({ id: 'b1', text: 'Signup', author: card('b', 'B'), updatedAt: 200 })
  const toAll = message({
    id: 'c1',
    kind: 'comment',
    text: 'Use the new API',
    author: you,
    updatedAt: 300
  })
  const toB = message({
    id: 'c2',
    kind: 'comment',
    text: 'Wait for A',
    author: you,
    to: 'b',
    updatedAt: 400
  })
  const reply = message({
    id: 'r1',
    kind: 'comment',
    text: 'Looks good',
    author: you,
    replyTo: 'a1',
    updatedAt: 500
  })
  const board = boardWith(a1, b1, toAll, toB, reply)
  const print = (caller: string): string =>
    formatMessages(selectMessages(board, caller, {}), { format: 'text', stamp })

  it("prints B's comment first under For you:, the rest with A's reply nested", () => {
    expect(print('b')).toBe(
      [
        'For you:',
        '[T400] Comment · You (user)',
        '  Wait for A',
        '',
        '[T300] Comment · You (user)',
        '  Use the new API',
        '',
        '[T100] Progress · A (card a)',
        '  Login form',
        '  ↳ You (T500): Looks good',
        ''
      ].join('\n')
    )
  })

  it("prints A's own message with its reply and the comment to everyone, not B's", () => {
    const text = print('a')
    expect(text).toBe(
      [
        '[T300] Comment · You (user)',
        '  Use the new API',
        '',
        '[T200] Progress · B (card b)',
        '  Signup',
        '',
        '[T100] Progress · A (card a)',
        '  Login form',
        '  ↳ You (T500): Looks good',
        ''
      ].join('\n')
    )
    expect(text).not.toContain('Wait for A')
  })
})

describe('checkComment (D10)', () => {
  const a1 = message({ id: 'a1', author: card('a') })
  const reply = message({ id: 'r1', kind: 'comment', author: you, replyTo: 'a1' })
  const board = boardWith(a1, reply)
  const targets = ['a', 'sh1']

  it('takes a comment to everyone, to a card or shell of the workspace, or a reply', () => {
    expect(checkComment(board, { text: '  hi\u0007 all \n' }, targets)).toEqual({
      ok: true,
      draft: { text: 'hi all' }
    })
    expect(checkComment(board, { text: 'wait', to: 'sh1' }, targets)).toEqual({
      ok: true,
      draft: { text: 'wait', to: 'sh1' }
    })
    expect(checkComment(board, { text: 'ok', replyTo: 'a1' }, targets)).toEqual({
      ok: true,
      draft: { text: 'ok', replyTo: 'a1' }
    })
    expect(checkComment(board, { text: 'x'.repeat(2000) }, targets).ok).toBe(true)
  })

  it('refuses an empty or too long text, a bad shape, and both to and replyTo', () => {
    const invalid = { ok: false, error: COMMENT_INVALID }
    expect(checkComment(board, { text: ' \n ' }, targets)).toEqual(invalid)
    expect(checkComment(board, { text: 'x'.repeat(2001) }, targets)).toEqual(invalid)
    expect(checkComment(board, null, targets)).toEqual(invalid)
    expect(checkComment(board, { text: 1 }, targets)).toEqual(invalid)
    expect(checkComment(board, { text: 'x', to: '' }, targets)).toEqual(invalid)
    expect(checkComment(board, { text: 'x', to: 'a', replyTo: 'a1' }, targets)).toEqual(invalid)
  })

  it('refuses a card or shell not in the workspace and a reply to a missing message or a reply', () => {
    expect(checkComment(board, { text: 'x', to: 'gone' }, targets)).toEqual({
      ok: false,
      error: COMMENT_TARGET_GONE
    })
    const gone = { ok: false, error: REPLY_PARENT_GONE }
    expect(checkComment(board, { text: 'x', replyTo: 'nope' }, targets)).toEqual(gone)
    expect(checkComment(board, { text: 'x', replyTo: 'r1' }, targets)).toEqual(gone)
  })
})

describe('parseMessageBoard (D14)', () => {
  it('reads a saved board, dropping malformed messages', () => {
    const saved = {
      version: 1,
      messages: [message({ id: 'ok' }), { id: 'bad' }],
      tombstones: { x: 5 },
      authors: { a: { doneAt: 3, at: 4 } },
      readMarks: { t: 7 },
      lastSeen: 9
    }
    const board = parseMessageBoard(saved)!
    expect(board.messages.map((m) => m.id)).toEqual(['ok'])
    expect(board).toMatchObject({
      tombstones: { x: 5 },
      authors: { a: { doneAt: 3, at: 4 } },
      readMarks: { t: 7 },
      lastSeen: 9
    })
    expect(parseMessageBoard({ version: 2 })).toBeNull()
    expect(parseMessageBoard('x')).toBeNull()
  })
})

describe('deleting by hand (D13)', () => {
  const a1 = message({ id: 'a1', author: card('a'), updatedAt: 10 })
  const a2 = message({ id: 'a2', author: card('a'), updatedAt: 20 })
  const b1 = message({ id: 'b1', author: card('b'), updatedAt: 30 })
  const reply = message({ id: 'r1', author: you, kind: 'comment', replyTo: 'a1', updatedAt: 40 })
  const comment = message({ id: 'c1', author: you, kind: 'comment', updatedAt: 50 })
  const board = boardWith(a1, a2, b1, reply, comment)

  it('deletes one message with its replies and remembers each id deleted', () => {
    const next = deleteMessage(board, 'a1', 99)
    expect(next.messages.map((m) => m.id)).toEqual(['a2', 'b1', 'c1'])
    expect(next.tombstones).toEqual({ a1: 99, r1: 99 })
  })

  it('changes nothing for an id it does not hold', () => {
    expect(deleteMessage(board, 'nope', 99)).toBe(board)
  })

  it("deletes an author's messages, the user's by the empty key, replies going with them", () => {
    const next = deleteAuthorMessages(board, 'a', 99)
    expect(next.messages.map((m) => m.id)).toEqual(['b1', 'c1'])
    expect(next.tombstones).toEqual({ a1: 99, a2: 99, r1: 99 })
    // The user's group holds comments, not replies (they show under their message).
    const user = deleteAuthorMessages(board, messageAuthorKey(you), 99)
    expect(user.messages.map((m) => m.id)).toEqual(['a1', 'a2', 'b1', 'r1'])
    expect(deleteAuthorMessages(board, 'nobody', 99)).toBe(board)
  })

  it('clears the board, every id remembered', () => {
    const next = clearMessages(board, 99)
    expect(next.messages).toEqual([])
    expect(Object.keys(next.tombstones).sort()).toEqual(['a1', 'a2', 'b1', 'c1', 'r1'])
    expect(clearMessages(emptyMessageBoard(), 99)).toEqual(emptyMessageBoard())
  })
})

describe('lastSeen and the badge (D16)', () => {
  it('counts agents’ messages updated after lastSeen, never the user’s', () => {
    const board = boardWith(
      message({ updatedAt: 10 }),
      message({ updatedAt: 20, author: card('b') }),
      message({ updatedAt: 30, author: you, kind: 'comment' })
    )
    expect(unseenCount(board)).toBe(2)
    expect(unseenCount({ ...board, lastSeen: 10 })).toBe(1)
    expect(unseenCount({ ...board, lastSeen: 20 })).toBe(0)
  })

  it('marks it seen at now, or at its newest message when that is later', () => {
    const board = boardWith(message({ updatedAt: 500 }))
    expect(markSeen(board, 100).lastSeen).toBe(500)
    expect(markSeen(board, 900).lastSeen).toBe(900)
    expect(unseenCount(markSeen(board, 100))).toBe(0)
  })
})

describe('expiry (D11, D12, AC13)', () => {
  const H = 3_600_000
  const T = 1_000_000_000
  const shell = (id: string): MessageAuthor => ({ kind: 'shell', id, title: 'Terminal 1' })
  const ids = (board: MessageBoard): string[] => board.messages.map((m) => m.id).sort()
  const twoByA = (): MessageBoard =>
    boardWith(
      message({ id: 'a1', postedAt: T - 5 * H }),
      message({ id: 'a2', kind: 'plan', postedAt: T - 4 * H })
    )

  it("removes a card's messages 72 h after it is moved to the last column", () => {
    const done = setAuthorClock(twoByA(), 'a', { done: true }, T)
    expect(done.authors['a']).toEqual({ doneAt: T, at: T })
    expect(ids(expireBoard(done, T + 71 * H))).toEqual(['a1', 'a2'])
    expect(ids(expireBoard(done, T + 72 * H))).toEqual(['a1', 'a2'])
    expect(ids(expireBoard(done, T + 72 * H + 1))).toEqual([])
  })

  it('stops the clock when the card is moved back out of the last column', () => {
    const done = setAuthorClock(twoByA(), 'a', { done: true }, T)
    const out = setAuthorClock(done, 'a', { done: false }, T + 10 * H)
    expect(out.authors['a']).toEqual({ at: T + 10 * H })
    expect(ids(expireBoard(out, T + 100 * H))).toEqual(['a1', 'a2'])
  })

  it('keeps a merged worktree card done when it leaves the last column', () => {
    // The renderer keeps a merged card done whatever its column, so nothing clears it.
    const merged = setAuthorClock(twoByA(), 'a', { done: true }, T)
    expect(setAuthorClock(merged, 'a', { done: true }, T + 5 * H)).toBe(merged)
    expect(ids(expireBoard(merged, T + 72 * H + 1))).toEqual([])
  })

  it("removes a deleted card's messages 72 h after its deletion, and its read mark", () => {
    const read = { ...twoByA(), readMarks: { a: T, b: T } }
    const gone = setAuthorClock(read, 'a', { gone: true }, T)
    expect(gone.authors['a']).toEqual({ goneAt: T, at: T })
    expect(setAuthorClock(gone, 'a', { gone: true }, T + H)).toBe(gone)
    expect(ids(expireBoard(gone, T + 72 * H))).toEqual(['a1', 'a2'])
    const later = expireBoard(gone, T + 72 * H + 1)
    expect(ids(later)).toEqual([])
    expect(later.readMarks).toEqual({ b: T })
    expect(later.authors).toEqual({})
  })

  it('removes a Terminal 1 message 72 h after its updatedAt, with no clock', () => {
    const board = boardWith(message({ id: 's1', author: shell('t1'), postedAt: T }))
    expect(ids(expireBoard(board, T + 72 * H))).toEqual(['s1'])
    expect(ids(expireBoard(board, T + 72 * H + 1))).toEqual([])
  })

  it('removes a reply with its parent, and comments by their target or their posting', () => {
    const board = setAuthorClock(
      boardWith(
        message({ id: 'a1', postedAt: T - H }),
        message({ id: 'r1', author: you, kind: 'comment', replyTo: 'a1', postedAt: T + 80 * H }),
        message({ id: 'c1', author: you, kind: 'comment', to: 'a', postedAt: T - 2 * H }),
        message({ id: 'c2', author: you, kind: 'comment', to: 'b', postedAt: T - 2 * H }),
        message({ id: 'c3', author: you, kind: 'comment', postedAt: T + 10 * H })
      ),
      'a',
      { done: true },
      T
    )
    expect(ids(expireBoard(board, T + 72 * H + 1))).toEqual(['c2', 'c3'])
    expect(ids(expireBoard(board, T + 82 * H + 1))).toEqual(['c2'])
  })

  it('drops tombstones over 72 h old, and changes nothing when nothing is due', () => {
    const board = { ...twoByA(), tombstones: { x: T, y: T + H } }
    expect(expireBoard(board, T + 72 * H + 1).tombstones).toEqual({ y: T + H })
    expect(expireBoard(board, T + 72 * H)).toBe(board)
  })

  it('takes a shorter expiry and tells when the next removal is due', () => {
    const done = setAuthorClock(twoByA(), 'a', { done: true }, T)
    expect(nextExpiry(done, T, 2000)).toBe(T + 2001)
    expect(ids(expireBoard(done, T + 2001, 2000))).toEqual([])
    expect(nextExpiry(twoByA(), T)).toBeUndefined()
  })

  it('reads only a done or a gone change', () => {
    expect(parseAuthorClockChange({ done: false })).toEqual({ done: false })
    expect(parseAuthorClockChange({ gone: true })).toEqual({ gone: true })
    for (const bad of [{ gone: false }, { done: 1 }, { done: true, gone: true }, null, 'x']) {
      expect(parseAuthorClockChange(bad)).toBeNull()
    }
  })
})

describe('review fixes (#85 D2, D8, D11, D12)', () => {
  const H = 3_600_000
  const T = 1_000_000_000
  const ids = (board: MessageBoard): string[] => board.messages.map((m) => m.id).sort()

  it('cleans control characters out of a message read from a file (D2)', () => {
    const esc = '\u001b]8;;http://x\u0007'
    const parsed = parseMessageBoard({
      version: 1,
      messages: [
        {
          ...message({ id: 'm', kind: 'files', text: `a\u001b[31mred\u009b2J\nnext\tline` }),
          files: [`src/${esc}a.ts`, '\u001b[2J', 'src/b.ts'],
          author: { kind: 'card', id: 'a', title: `A\u001b[1m\nB` },
          branch: `main\u001b[0m`
        }
      ],
      tombstones: {},
      authors: {},
      readMarks: {}
    })!
    const [m] = parsed.messages
    expect(m.text).toBe('a[31mred2J\nnext\tline')
    expect(m.files).toEqual(['src/]8;;http://xa.ts', '[2J', 'src/b.ts'])
    expect(m.author.title).toBe('A[1mB')
    expect(m.branch).toBe('main[0m')
  })

  it('prints no control characters, whatever a message holds (D2, D7)', () => {
    const raw = message({
      text: 'x\u001b[2Jy\nz',
      files: ['a\u001b.ts'],
      author: { kind: 'card', id: 'a\u0007', title: 'T\u001b\nU' },
      branch: 'b\u009b'
    })
    const reply = message({ author: you, kind: 'comment', text: 'r\u001bs', replyTo: raw.id })
    const printed = formatMessages(selectMessages(boardWith(raw, reply), 'other', {}), {
      format: 'text',
      stamp
    })
    // eslint-disable-next-line no-control-regex
    expect(printed).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/)
    expect(printed).toContain('x[2Jy\n  z')
    expect(printed).toContain('TU (card a, branch b)')
  })

  it("drops a done card's read mark with its expired messages, keeping its clock (D8)", () => {
    const board = setAuthorClock(
      { ...boardWith(message({ id: 'a1', postedAt: T - H })), readMarks: { a: T, b: T } },
      'a',
      { done: true },
      T
    )
    const later = expireBoard(board, T + 72 * H + 1)
    expect(ids(later)).toEqual([])
    expect(later.readMarks).toEqual({ b: T })
    expect(later.authors['a']).toEqual({ doneAt: T, at: T })
  })

  it('expires a comment to a shell 72 h after its updatedAt (D12)', () => {
    const board = boardWith(
      message({ id: 'c1', author: you, kind: 'comment', to: 's', toShell: true, postedAt: T })
    )
    expect(ids(expireBoard(board, T + 72 * H))).toEqual(['c1'])
    expect(ids(expireBoard(board, T + 72 * H + 1))).toEqual([])
    expect(parseMessageBoard(board)!.messages[0].toShell).toBe(true)
    // Only a comment to someone carries it.
    const bad = { ...board, messages: [{ ...board.messages[0], to: undefined }] }
    expect(parseMessageBoard(bad)!.messages).toEqual([])
  })

  it('a returned author is no longer gone (D11)', () => {
    const gone = setAuthorClock(boardWith(message({ id: 'a1' })), 'a', { gone: true }, T)
    expect(parseAuthorClockChange({ returned: true })).toEqual({ returned: true })
    const back = setAuthorClock(gone, 'a', { returned: true }, T + H)
    expect(back.authors['a']).toEqual({ at: T + H })
    expect(setAuthorClock(back, 'a', { returned: true }, T + 2 * H)).toBe(back)
    expect(ids(expireBoard(back, T + 100 * H))).toEqual(['a1'])
  })
})
