import * as nodeFs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageDraft } from './message-board'
import { MessageBoardStore } from './message-board-store'
import { MESSAGES_SYNC_DELAY_MS, MessageSync } from './message-sync'
import { parseMessagesFile } from './message-sync-file'
import type { SyncFileHandle, SyncFolderFs } from './sync-folder'

// The Sync folder's bikube-messages.json on main's side (#85 D15, AC17), on an in-memory folder and
// stores on real temporary folders: one store and one MessageSync per machine.

const F = '/sync'
const FILE = '/sync/bikube-messages.json'

class FakeFs implements SyncFolderFs {
  files = new Map<string, string>()
  dirs = new Set([F])
  writes = 0
  async readFile(path: string): Promise<string> {
    const text = this.files.get(path)
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return text
  }
  async stat(path: string): Promise<{ isDirectory(): boolean }> {
    if (this.dirs.has(path)) return { isDirectory: () => true }
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
  async open(path: string): Promise<SyncFileHandle> {
    if (!this.dirs.has(dirname(path))) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return {
      writeFile: async (data) => {
        this.files.set(path, data)
      },
      sync: async () => {},
      close: async () => {}
    }
  }
  async rename(from: string, to: string): Promise<void> {
    this.writes++
    this.files.set(to, this.files.get(from)!)
    this.files.delete(from)
  }
}

let root: string
let fs: FakeFs
let clock: number

interface Machine {
  store: MessageBoardStore
  sync: MessageSync
  folder: string | null
  workspaces: string[]
}

let machines = 0
function machine(): Machine {
  const name = `m${++machines}`
  let tail: Promise<unknown> = Promise.resolve()
  let n = 0
  const store = new MessageBoardStore({
    dir: join(root, name),
    fs: nodeFs,
    now: () => clock,
    newId: () => `${name}-${++n}`,
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {}
  })
  const m: Machine = { store, sync: null as unknown as MessageSync, folder: F, workspaces: ['w1'] }
  m.sync = new MessageSync({
    fs,
    folder: () => m.folder,
    enqueue: <T>(operation: () => Promise<T>, fallback: T): Promise<T> => {
      const run = tail.then(operation).catch(() => fallback)
      tail = run
      return run
    },
    workspaceIds: () => m.workspaces,
    boards: store,
    now: () => clock,
    log: () => {}
  })
  store.onChange(() => m.sync.noteChange())
  return m
}

const draft = (text: string, author = 'a'): MessageDraft => ({
  kind: 'progress',
  text,
  files: [],
  author: { kind: 'card', id: author, title: author.toUpperCase() }
})

const texts = (m: Machine): string[] =>
  m.store
    .get('w1')
    .messages.map((x) => x.text)
    .sort()

const fileTexts = (): string[] => {
  const parsed = parseMessagesFile(fs.files.get(FILE) ?? '')
  if (!parsed.ok) return []
  return (parsed.boards['w1']?.messages ?? []).map((x) => x.text).sort()
}

/** Fires the 200 ms timers and lets the queued operations finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(MESSAGES_SYNC_DELAY_MS)
}

beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'bikube-message-sync-'))
  fs = new FakeFs()
  clock = 1_000_000
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('MessageSync (#85 D15)', () => {
  it('writes a post 200 ms later, which the other machine reads, without read marks', async () => {
    const a = machine()
    const b = machine()
    a.store.post('w1', draft('from A'))
    a.store.read('w1', 'a')
    await vi.advanceTimersByTimeAsync(MESSAGES_SYNC_DELAY_MS - 1)
    expect(fs.files.has(FILE)).toBe(false)
    await settle()
    expect(fileTexts()).toEqual(['from A'])
    expect(fs.files.get(FILE)).not.toContain('readMarks')
    expect(fs.files.get(FILE)).not.toContain('lastSeen')
    await b.sync.sync()
    expect(texts(b)).toEqual(['from A'])
  })

  it('a merge that changes nothing writes nothing, and nothing echoes back', async () => {
    const a = machine()
    const b = machine()
    a.store.post('w1', draft('from A'))
    await settle()
    expect(fs.writes).toBe(1)
    await b.sync.sync()
    await settle()
    await a.sync.sync()
    await settle()
    expect(fs.writes).toBe(1)
    // A read mark is this machine's: no write either.
    b.store.read('w1', 'b')
    await settle()
    expect(fs.writes).toBe(1)
  })

  it('keeps both of two posts made at the same time', async () => {
    const a = machine()
    const b = machine()
    a.store.post('w1', draft('from A', 'a'))
    b.store.post('w1', draft('from B', 'b'))
    await settle()
    // Each wrote over the other's read; the next read of each merges and writes what is missing.
    await a.sync.sync()
    await b.sync.sync()
    await a.sync.sync()
    expect(fileTexts()).toEqual(['from A', 'from B'])
    expect(texts(a)).toEqual(['from A', 'from B'])
    expect(texts(b)).toEqual(['from A', 'from B'])
  })

  it('a message deleted on A is gone on B and never comes back', async () => {
    const a = machine()
    const b = machine()
    const posted = a.store.post('w1', draft('from A'))
    if (!posted.ok) throw new Error('not posted')
    await settle()
    await b.sync.sync()
    expect(texts(b)).toEqual(['from A'])
    a.store.deleteMessage('w1', posted.message.id)
    await settle()
    await b.sync.sync()
    expect(texts(b)).toEqual([])
    // B's next change writes its board, without the message.
    b.store.post('w1', draft('from B', 'b'))
    await settle()
    await a.sync.sync()
    expect(texts(a)).toEqual(['from B'])
    expect(fileTexts()).toEqual(['from B'])
  })

  it('never writes over an unreadable file, and local posting goes on', async () => {
    const a = machine()
    fs.files.set(FILE, '{ not json')
    a.store.post('w1', draft('from A'))
    await settle()
    await a.sync.sync()
    expect(fs.files.get(FILE)).toBe('{ not json')
    expect(texts(a)).toEqual(['from A'])
    fs.files.set(FILE, '{"version":1,"workspaces":{}}')
    await a.sync.sync()
    expect(fileTexts()).toEqual(['from A'])
  })

  it('leaves out workspaces the synced board lacks, and touches none of them here', async () => {
    const a = machine()
    a.store.post('w2', { ...draft('elsewhere') })
    a.store.post('w1', draft('from A'))
    await settle()
    const parsed = parseMessagesFile(fs.files.get(FILE)!)
    expect(parsed.ok && Object.keys(parsed.boards)).toEqual(['w1'])
    fs.files.set(
      FILE,
      fs.files
        .get(FILE)!
        .replace('"w1"', '"w3"')
        .replace(/"workspaceId": "w1"/g, '"workspaceId": "w3"')
    )
    await a.sync.sync()
    expect(a.store.get('w3').messages).toEqual([])
  })

  it('does nothing while sync is off or its folder is gone', async () => {
    const a = machine()
    a.folder = null
    a.store.post('w1', draft('from A'))
    await settle()
    expect(fs.files.size).toBe(0)
    a.folder = F
    fs.dirs.clear()
    await a.sync.sync()
    expect(fs.files.size).toBe(0)
    fs.dirs.add(F)
    await a.sync.sync()
    expect(fileTexts()).toEqual(['from A'])
  })

  it('flush writes a pending change at once', async () => {
    const a = machine()
    a.store.post('w1', draft('from A'))
    expect(a.sync.busy()).toBe(true)
    await a.sync.flush()
    expect(fileTexts()).toEqual(['from A'])
    expect(a.sync.busy()).toBe(false)
  })

  it("keeps the file's workspaces this machine hasn't saved yet when it writes (#85 review)", async () => {
    const b = machine()
    b.workspaces = ['w3']
    b.store.post('w3', { ...draft('on w3') })
    await settle()
    const a = machine()
    a.store.post('w1', draft('from A'))
    await settle()
    await a.sync.sync()
    const parsed = parseMessagesFile(fs.files.get(FILE)!)
    expect(parsed.ok && Object.keys(parsed.boards).sort()).toEqual(['w1', 'w3'])
    expect(fileTexts()).toEqual(['from A'])
    // A's own read mark is no change of the file: nothing to write.
    const writes = fs.writes
    a.store.read('w1', 'a')
    await settle()
    expect(fs.writes).toBe(writes)
  })

  it('never brings back nor writes a board deleted here before the state was saved', async () => {
    const a = machine()
    a.store.post('w1', draft('from A'))
    await settle()
    expect(fileTexts()).toEqual(['from A'])
    a.store.deleteBoard('w1')
    // The saved state still holds w1 for a moment.
    await a.sync.sync()
    expect(a.store.get('w1').messages).toEqual([])
    a.store.post('w2', draft('w2'))
    a.workspaces = ['w1', 'w2']
    await settle()
    await a.sync.sync()
    const parsed = parseMessagesFile(fs.files.get(FILE)!)
    expect(parsed.ok && Object.keys(parsed.boards)).toEqual(['w2'])
  })
})
