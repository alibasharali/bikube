import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  emptyMessageBoard,
  formatMessages,
  MESSAGES_EXPIRY_MS,
  selectMessages,
  type MessageDraft
} from './message-board'
import { boardFileName, MessageBoardStore } from './message-board-store'

// Main's message boards on this machine (#85 D14) on real temporary folders.

let root: string
let dir: string
let clock: number
let timers: (() => void)[]
let changes: string[]
let store: MessageBoardStore

const makeStore = (): MessageBoardStore => {
  let n = 0
  const made = new MessageBoardStore({
    dir,
    fs,
    now: () => clock,
    newId: () => `id-${++n}`,
    log: () => {},
    setTimer: (run) => {
      timers.push(run)
      return timers.length
    },
    clearTimer: () => {}
  })
  made.onChange((workspaceId) => changes.push(workspaceId))
  return made
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bikube-messages-'))
  dir = join(root, 'message-boards')
  clock = 1000
  timers = []
  changes = []
  store = makeStore()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const draft = (over: Partial<MessageDraft> = {}): MessageDraft => ({
  kind: 'plan',
  text: 'Add login',
  files: ['src/a.ts'],
  author: { kind: 'card', id: 'a', title: 'A' },
  branch: 'main',
  ...over
})

const fileOf = (workspaceId: string): string => join(dir, boardFileName(workspaceId))
const mode = (path: string): number => statSync(path).mode & 0o777
/** Runs the debounced writes due now. */
const runTimers = (): void => {
  const due = timers
  timers = []
  for (const run of due) run()
}

describe('MessageBoardStore (#85 D14)', () => {
  it('posts a message, telling listeners, and writes it 200 ms later, 0700 and 0600', () => {
    const posted = store.post('w1', draft())
    expect(posted).toEqual({
      ok: true,
      message: expect.objectContaining({ id: 'id-1', workspaceId: 'w1', postedAt: 1000 })
    })
    expect(changes).toEqual(['w1'])
    expect(store.get('w1').messages).toHaveLength(1)
    expect(readdirSync(root)).toEqual([])
    runTimers()
    const name = `${createHash('sha256').update('w1').digest('hex')}.json`
    expect(boardFileName('w1')).toBe(name)
    expect(readdirSync(dir)).toEqual([name])
    expect(mode(dir)).toBe(0o700)
    expect(mode(fileOf('w1'))).toBe(0o600)
    const saved = JSON.parse(readFileSync(fileOf('w1'), 'utf8'))
    expect(saved).toMatchObject({ version: 1, tombstones: {}, authors: {}, readMarks: {} })
    expect(saved.messages[0]).toMatchObject({ id: 'id-1', text: 'Add login' })
  })

  it('refuses a malformed draft, writing nothing', () => {
    expect(store.post('w1', { ...draft(), text: '' })).toEqual({
      ok: false,
      error: 'board: invalid request'
    })
    expect(changes).toEqual([])
  })

  it('reads a board back after a restart, read marks included', () => {
    store.post('w1', draft())
    expect(store.read('w1', 't').since).toBeUndefined()
    store.flush()
    const again = makeStore()
    expect(again.get('w1').messages.map((m) => m.id)).toEqual(['id-1'])
    expect(again.read('w1', 't').since).toBe(1000)
    expect(again.get('w2')).toEqual(emptyMessageBoard())
  })

  it('stamps a post after every read mark, so --new sees it', () => {
    store.post('w1', draft())
    store.read('w1', 't')
    const later = store.post('w1', draft({ text: 'two' }))
    expect(later.ok && later.message.updatedAt).toBe(1001)
  })

  it('adds a user comment', () => {
    clock = 5000
    const comment = store.comment('w1', 'hi all')
    expect(comment).toMatchObject({ kind: 'comment', text: 'hi all', author: { kind: 'user' } })
    expect(store.comment('w1', '  ')).toBeNull()
  })

  it("posts the view's comment, to a card or as a reply, refusing what checkComment refuses", () => {
    clock = 5000
    const posted = store.post('w1', draft())
    const parent = posted.ok ? posted.message.id : ''
    expect(store.postComment('w1', { text: ' Wait for A ', to: 'b' }, ['a', 'b'])).toEqual({
      ok: true,
      message: expect.objectContaining({
        kind: 'comment',
        text: 'Wait for A',
        to: 'b',
        author: { kind: 'user', title: 'You' }
      })
    })
    const reply = store.postComment('w1', { text: 'Looks good', replyTo: parent }, [])
    expect(reply.ok && reply.message.replyTo).toBe(parent)
    changes = []
    expect(store.postComment('w1', { text: 'x', to: 'gone' }, ['a'])).toEqual({
      ok: false,
      error: 'the card or shell it is for is gone'
    })
    expect(store.postComment('w1', { text: 'x', replyTo: 'nope' }, [])).toEqual({
      ok: false,
      error: 'the message it replies to is gone'
    })
    expect(store.postComment('\n', { text: 'x' }, [])).toEqual({
      ok: false,
      error: 'not a valid comment'
    })
    expect(changes).toEqual([])
    expect(store.get('w1').messages).toHaveLength(3)
  })

  it('deletes a board and its file, and prunes those of other workspaces', () => {
    store.post('w1', draft())
    store.post('w2', draft())
    store.post('w3', draft())
    store.flush()
    writeFileSync(join(dir, 'stray.tmp'), '')
    store.deleteBoard('w1')
    expect(store.get('w1')).toEqual(emptyMessageBoard())
    expect(fs.existsSync(fileOf('w1'))).toBe(false)
    store.prune(['w2'])
    expect(readdirSync(dir)).toEqual([boardFileName('w2')])
    expect(store.get('w3').messages).toEqual([])
  })

  it('takes an unreadable file as an empty board', () => {
    fs.mkdirSync(dir, { recursive: true })
    writeFileSync(fileOf('w1'), '{nope')
    expect(store.get('w1')).toEqual(emptyMessageBoard())
  })

  describe('expiry (#85 D11, D12)', () => {
    const H = 3_600_000

    it("sets an author's clock, telling listeners, and removes its messages once due", () => {
      store.post('w1', draft())
      changes = []
      store.setClock('w1', 'a', { done: true })
      expect(store.get('w1').authors).toEqual({ a: { doneAt: 1000, at: 1000 } })
      expect(changes).toEqual(['w1'])
      store.setClock('w1', 'a', { done: true })
      expect(changes).toEqual(['w1'])
      expect(store.nextExpiry()).toBe(1000 + 72 * H + 1)
      clock = 1000 + 72 * H
      store.expire(['w1'])
      expect(store.get('w1').messages).toHaveLength(1)
      clock += 1
      store.expire(['w1'])
      expect(store.get('w1').messages).toEqual([])
      expect(changes).toEqual(['w1', 'w1'])
      expect(store.nextExpiry()).toBeUndefined()
    })

    it('expires on every change, with a shorter expiry when given one', () => {
      const short = new MessageBoardStore({
        dir,
        fs,
        now: () => clock,
        newId: () => `s-${clock}`,
        expiryMs: 2000,
        log: () => {},
        setTimer: () => 0,
        clearTimer: () => {}
      })
      short.post('w1', draft())
      short.setClock('w1', 'a', { done: true })
      clock = 4000
      short.post('w1', draft({ author: { kind: 'card', id: 'b', title: 'B' } }))
      expect(short.get('w1').messages.map((m) => m.author.id)).toEqual(['b'])
    })

    it('refuses a malformed clock change or id', () => {
      store.setClock('w1', 'a', { done: 'yes' })
      store.setClock('w1', '', { gone: true })
      expect(store.get('w1').authors).toEqual({})
      expect(changes).toEqual([])
    })
  })

  describe('one rolling files message per author (#85 D6, AC7)', () => {
    const files = (list: string[], more = 0, id = 'c'): unknown => ({
      files: list,
      more,
      author: { kind: 'card', id, title: id.toUpperCase() },
      branch: 'main'
    })

    it('adds a Files message, then replaces its files and updatedAt keeping its id and postedAt', () => {
      const first = store.postFiles('w1', files(['src/x.ts', 'README.md']))
      expect(first).toEqual({
        ok: true,
        message: {
          id: 'id-1',
          workspaceId: 'w1',
          kind: 'files',
          text: '',
          files: ['src/x.ts', 'README.md'],
          author: { kind: 'card', id: 'c', title: 'C' },
          branch: 'main',
          postedAt: 1000,
          updatedAt: 1000
        }
      })
      clock = 2000
      store.post('w1', draft({ author: { kind: 'card', id: 'c', title: 'C' } }))
      clock = 3000
      const second = store.postFiles('w1', files(['src/x.ts', 'README.md', 'src/y.ts'], 7))
      expect(second.ok && second.message).toMatchObject({
        id: 'id-1',
        files: ['src/x.ts', 'README.md', 'src/y.ts'],
        filesMore: 7,
        postedAt: 1000,
        updatedAt: 3000
      })
      const board = store.get('w1')
      expect(board.messages.filter((m) => m.kind === 'files')).toHaveLength(1)
      expect(board.messages).toHaveLength(2)
      // Another author has its own.
      expect(store.postFiles('w1', files(['a'], 0, 'd'))).toMatchObject({
        ok: true,
        message: { id: 'id-3' }
      })
    })

    it('changes nothing when the list is the same, and refuses a malformed report', () => {
      store.postFiles('w1', files(['a']))
      changes = []
      clock = 5000
      const same = store.postFiles('w1', files(['a']))
      expect(same.ok && same.message.updatedAt).toBe(1000)
      expect(changes).toEqual([])
      for (const bad of [
        files([]),
        files(['a'], -1),
        { ...(files(['a']) as object), author: { kind: 'user', title: 'You' } },
        files(Array.from({ length: 51 }, (_, i) => `f${i}`))
      ]) {
        expect(store.postFiles('w1', bad)).toEqual({ ok: false, error: 'board: invalid request' })
      }
    })
  })
  describe('deleting by hand and lastSeen (#85 D13, D16)', () => {
    it('deletes a message, an author’s and all, recording tombstones and telling listeners', () => {
      store.post('w1', draft())
      store.post('w1', draft({ text: 'two' }))
      store.post('w1', draft({ author: { kind: 'card', id: 'b', title: 'B' } }))
      store.comment('w1', 'hi')
      changes = []
      clock = 9000
      store.deleteMessage('w1', 'id-1')
      expect(store.get('w1').tombstones).toEqual({ 'id-1': 9000 })
      store.deleteAuthor('w1', 'b')
      expect(store.get('w1').messages.map((m) => m.id)).toEqual(['id-2', 'id-4'])
      store.deleteAuthor('w1', '')
      expect(store.get('w1').messages.map((m) => m.id)).toEqual(['id-2'])
      store.clear('w1')
      expect(store.get('w1').messages).toEqual([])
      expect(Object.keys(store.get('w1').tombstones).sort()).toEqual([
        'id-1',
        'id-2',
        'id-3',
        'id-4'
      ])
      expect(changes).toEqual(['w1', 'w1', 'w1', 'w1'])
      // Nothing to delete changes nothing.
      store.deleteMessage('w1', 'id-1')
      store.clear('w1')
      store.deleteAuthor('w1', 'nobody')
      expect(changes).toHaveLength(4)
      runTimers()
      expect(JSON.parse(readFileSync(fileOf('w1'), 'utf8')).tombstones).toMatchObject({
        'id-1': 9000
      })
    })

    it('marks the board seen, saved across a restart', () => {
      store.post('w1', draft())
      clock = 4000
      store.seen('w1')
      expect(store.get('w1').lastSeen).toBe(4000)
      store.flush()
      expect(makeStore().get('w1').lastSeen).toBe(4000)
    })

    it('ignores malformed ids', () => {
      store.deleteMessage('', 'x')
      store.deleteMessage('w1', '')
      store.deleteAuthor('w1', 'a\nb')
      store.clear('')
      store.seen('')
      expect(changes).toEqual([])
    })
  })

  describe('a synced copy (D15)', () => {
    it('merges it in, telling and saving, keeping read marks and lastSeen', () => {
      const posted = store.post('w1', draft())
      if (!posted.ok) throw new Error('not posted')
      store.read('w1', 'a')
      store.seen('w1')
      changes = []
      const theirs = { ...posted.message, id: 'other', text: 'from B' }
      store.applySynced('w1', { messages: [theirs], tombstones: {}, authors: {} })
      expect(changes).toEqual(['w1'])
      const board = store.get('w1')
      expect(board.messages.map((m) => m.text)).toEqual(['Add login', 'from B'])
      expect(board.readMarks).toHaveProperty('a')
      expect(board.lastSeen).toBeDefined()
      store.flush()
      expect(makeStore().get('w1').messages).toHaveLength(2)
    })

    it('changes nothing for a copy it already holds', () => {
      const posted = store.post('w1', draft())
      if (!posted.ok) throw new Error('not posted')
      changes = []
      store.applySynced('w1', { messages: [posted.message], tombstones: {}, authors: {} })
      expect(changes).toEqual([])
    })

    it('never brings back a message that expired here from a stale copy with the same clock', () => {
      const posted = store.post('w1', draft())
      if (!posted.ok) throw new Error('not posted')
      store.setClock('w1', 'a', { gone: true })
      const clock0 = store.get('w1').authors['a']!
      clock += MESSAGES_EXPIRY_MS + 1
      store.expire(['w1'])
      expect(store.get('w1').messages).toEqual([])
      expect(store.get('w1').authors).toEqual({})
      changes = []
      store.applySynced('w1', {
        messages: [posted.message],
        tombstones: {},
        authors: { a: clock0 }
      })
      expect(store.get('w1').messages).toEqual([])
      expect(changes).toEqual([])
    })

    it('removes what the copy tombstoned', () => {
      const posted = store.post('w1', draft())
      if (!posted.ok) throw new Error('not posted')
      store.applySynced('w1', {
        messages: [],
        tombstones: { [posted.message.id]: clock },
        authors: {}
      })
      expect(store.get('w1').messages).toEqual([])
      expect(store.get('w1').tombstones).toEqual({ [posted.message.id]: clock })
    })
  })

  describe('review fixes', () => {
    it('marks a comment to a named shell, which then goes 72 h after it (D12)', () => {
      const posted = store.postComment('w1', { text: 'hi', to: 's' }, ['a', 's'], ['s'])
      expect(posted.ok && posted.message.toShell).toBe(true)
      const toCard = store.postComment('w1', { text: 'hi', to: 'a' }, ['a', 's'], ['s'])
      expect(toCard.ok && toCard.message.toShell).toBeUndefined()
      clock += MESSAGES_EXPIRY_MS + 1
      store.expire(['w1'])
      expect(store.get('w1').messages.map((m) => m.to)).toEqual(['a'])
    })

    it('keeps the read mark of a card done over 72 h ago, so --new then prints nothing (D8)', () => {
      store.post('w1', draft({ author: { kind: 'card', id: 'b', title: 'B' } }))
      store.setClock('w1', 'a', { done: true })
      clock += MESSAGES_EXPIRY_MS + 1
      store.expire(['w1'])
      const first = store.read('w1', 'a')
      expect(first.since).toBeUndefined()
      expect(store.get('w1').readMarks).toHaveProperty('a')
      const second = store.read('w1', 'a')
      expect(second.since).toBeDefined()
      const shown = selectMessages(second.board, 'a', { since: second.since })
      expect(formatMessages(shown, { format: 'text', newOnly: true })).toBe('')
    })

    it('never recreates a board deleted this run from a synced copy (D13)', () => {
      const posted = store.post('w1', draft())
      if (!posted.ok) throw new Error('not posted')
      runTimers()
      store.deleteBoard('w1')
      changes = []
      store.applySynced('w1', { messages: [posted.message], tombstones: {}, authors: {} })
      runTimers()
      expect(changes).toEqual([])
      expect(store.get('w1').messages).toEqual([])
      expect(store.deleted('w1')).toBe(true)
      expect(fs.existsSync(fileOf('w1'))).toBe(false)
    })
  })
})
