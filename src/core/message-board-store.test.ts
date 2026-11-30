import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emptyMessageBoard, type MessageDraft } from './message-board'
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
})
