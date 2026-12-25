import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardCommand } from './board-args'
import { NOT_IN_A_CARD } from './board-commands'
import { NO_ANSWER } from './board-client'
import type { BoardRequest } from './board-protocol'
import { BoardRelay, NO_WINDOW } from './board-relay'

interface Win {
  name: string
}

const win: Win = { name: 'main' }
const other: Win = { name: 'other' }
const request: BoardRequest = { v: 1, cardId: 'c1', command: 'move', card: '.', column: 'Done' }

let owners: Map<string, Win | null>
let sent: { owner: Win; requestId: string; cardId: string; command: BoardCommand }[]
let cancelled: { owner: Win; requestId: string }[]
let relay: BoardRelay<Win>

beforeEach(() => {
  vi.useFakeTimers()
  owners = new Map([['c1', win]])
  sent = []
  cancelled = []
  relay = new BoardRelay<Win>(
    (cardId) => owners.get(cardId),
    (owner, requestId, cardId, command) => sent.push({ owner, requestId, cardId, command }),
    1000,
    (owner, requestId) => cancelled.push({ owner, requestId })
  )
})

afterEach(() => {
  vi.useRealTimers()
})

describe('BoardRelay', () => {
  it("forwards a request to the calling card's window and relays its answer (#9 D10)", async () => {
    const reply = relay.handle(request)
    expect(sent).toEqual([
      {
        owner: win,
        requestId: expect.any(String),
        cardId: 'c1',
        command: { command: 'move', card: '.', column: 'Done' }
      }
    ])
    expect(relay.answer(win, sent[0].requestId, { ok: false, error: 'board: x' })).toBe(true)
    await expect(reply).resolves.toEqual({ ok: false, error: 'board: x' })
  })

  it("forwards a list and relays its answer's output, refusing a non-string output", async () => {
    const reply = relay.handle({ v: 1, cardId: 'c1', command: 'list', format: 'json' })
    expect(sent[0].command).toEqual({ command: 'list', format: 'json' })
    expect(relay.answer(win, sent[0].requestId, { ok: true, output: 7 })).toBe(false)
    expect(relay.answer(win, sent[0].requestId, { ok: true, output: '{}\n' })).toBe(true)
    await expect(reply).resolves.toEqual({ ok: true, output: '{}\n' })
  })

  it('forwards a create and a rename with their titles', () => {
    void relay.handle({ v: 1, cardId: 'c1', command: 'create', column: 'Backlog', title: 'x' })
    void relay.handle({ v: 1, cardId: 'c1', command: 'rename', card: '.', title: 'y' })
    expect(sent.map((s) => s.command)).toEqual([
      { command: 'create', column: 'Backlog', title: 'x' },
      { command: 'rename', card: '.', title: 'y' }
    ])
  })

  it('forwards a status command with its text', () => {
    void relay.handle({ v: 1, cardId: 'c1', command: 'status', card: 'web', text: 'hi' })
    expect(sent[0].command).toEqual({ command: 'status', card: 'web', text: 'hi' })
  })

  it('forwards an activity command with its value (#31 D12)', () => {
    void relay.handle({ v: 1, cardId: 'c1', command: 'activity', card: '.', activity: 'question' })
    expect(sent[0].command).toEqual({ command: 'activity', card: '.', activity: 'question' })
  })

  it('forwards a setup command with its result (#39 D4)', () => {
    void relay.handle({ v: 1, cardId: 'c1', command: 'setup', card: '.', result: 'failed' })
    expect(sent[0].command).toEqual({ command: 'setup', card: '.', result: 'failed' })
  })

  it('forwards a usage command with its usage (#50 D5)', () => {
    const usage = {
      input: 1,
      output: 2,
      cacheWrite: 0,
      cacheRead: 0,
      tokens: 3,
      context: 1,
      model: null
    }
    void relay.handle({ v: 1, cardId: 'c1', command: 'usage', card: '.', usage })
    expect(sent[0].command).toEqual({ command: 'usage', card: '.', usage })
  })

  it('refuses a card with no live session without asking any window (#9 D3)', async () => {
    await expect(relay.handle({ ...request, cardId: 'gone' })).resolves.toEqual({
      ok: false,
      error: NOT_IN_A_CARD
    })
    expect(sent).toEqual([])
  })

  it("reports no open window when the card's window is gone (#9 D9)", async () => {
    owners.set('c1', null)
    await expect(relay.handle(request)).resolves.toEqual({ ok: false, error: NO_WINDOW })
    expect(sent).toEqual([])
  })

  it('accepts an answer only from the window asked, once, for an outstanding id (#9 D10)', async () => {
    const reply = relay.handle(request)
    const { requestId } = sent[0]
    expect(relay.answer(other, requestId, { ok: true })).toBe(false)
    expect(relay.answer(win, 'unknown', { ok: true })).toBe(false)
    expect(relay.answer(win, requestId, { ok: true })).toBe(true)
    expect(relay.answer(win, requestId, { ok: false, error: 'late' })).toBe(false)
    await expect(reply).resolves.toEqual({ ok: true })
  })

  it('ignores a malformed answer and keeps waiting', async () => {
    const reply = relay.handle(request)
    const { requestId } = sent[0]
    expect(relay.answer(win, requestId, { ok: 'yes' })).toBe(false)
    expect(relay.answer(win, requestId, { ok: false, error: 42 })).toBe(false)
    expect(relay.answer(win, requestId, { ok: false, error: 'x'.repeat(9000) })).toBe(false)
    expect(relay.answer(win, requestId, null)).toBe(false)
    expect(relay.answer(win, requestId, { ok: false, error: 'board: y', extra: 1 })).toBe(true)
    await expect(reply).resolves.toEqual({ ok: false, error: 'board: y' })
  })

  it('answers no answer when the window does not reply in time (#9 D9)', async () => {
    const reply = relay.handle(request)
    vi.advanceTimersByTime(1000)
    await expect(reply).resolves.toEqual({ ok: false, error: NO_ANSWER })
    expect(relay.answer(win, sent[0].requestId, { ok: true })).toBe(false)
  })

  it("answers no open window for a window's outstanding requests when it goes away", async () => {
    const reply = relay.handle(request)
    relay.release(win)
    await expect(reply).resolves.toEqual({ ok: false, error: NO_WINDOW })
  })

  it("answers no answer at once for a page's pending requests when it reloads or crashes (#9 D9)", async () => {
    const mine = relay.handle(request)
    owners.set('c2', other)
    const theirs = relay.handle({ ...request, cardId: 'c2' })
    relay.releasePage(win)
    await expect(mine).resolves.toEqual({ ok: false, error: NO_ANSWER })
    // The window's new page can't answer a request sent to the old one.
    expect(relay.answer(win, sent[0].requestId, { ok: true })).toBe(false)
    // Another window's requests keep waiting.
    expect(relay.answer(other, sent[1].requestId, { ok: true })).toBe(true)
    await expect(theirs).resolves.toEqual({ ok: true })
  })

  it('answers no open window when sending to the window throws', async () => {
    relay = new BoardRelay<Win>(
      () => win,
      () => {
        throw new Error('destroyed')
      },
      1000
    )
    await expect(relay.handle(request)).resolves.toEqual({ ok: false, error: NO_WINDOW })
  })
})

describe('BoardRelay: a client that leaves before its reply (#81 D20)', () => {
  const wait: BoardRequest = { v: 1, cardId: 'c1', command: 'wait', card: 'x' }

  it('drops the pending request and tells its window to cancel it', async () => {
    const gone = new AbortController()
    const reply = relay.handle(wait, gone.signal)
    const { requestId } = sent[0]
    gone.abort()
    expect(cancelled).toEqual([{ owner: win, requestId }])
    await expect(reply).resolves.toEqual({ ok: false, error: NO_ANSWER })
    // Its answer arrives too late to be taken, and its timer is gone.
    expect(relay.answer(win, requestId, { ok: true })).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels nothing once answered, or for a client already gone', async () => {
    const gone = new AbortController()
    const reply = relay.handle(wait, gone.signal)
    relay.answer(win, sent[0].requestId, { ok: true, output: 'waiting\n' })
    gone.abort()
    await expect(reply).resolves.toEqual({ ok: true, output: 'waiting\n' })
    const left = new AbortController()
    left.abort()
    await expect(relay.handle(wait, left.signal)).resolves.toEqual({ ok: false, error: NO_ANSWER })
    expect(sent).toHaveLength(1)
    expect(cancelled).toEqual([])
  })
})

describe('BoardRelay across workspaces (#69 D6–D8)', () => {
  it('forwards workspaces, a workspace, and create with its agent and description', () => {
    const commands: BoardCommand[] = [
      { command: 'workspaces', format: 'json' },
      { command: 'list', format: 'text', workspace: 'b' },
      {
        command: 'create',
        column: 'T',
        title: 'x',
        workspace: 'b',
        agent: 'codex',
        description: 'd'
      },
      { command: 'rename', card: 'x', title: 'y', workspace: 'b' },
      { command: 'move', card: 'x', column: 'Done', workspace: 'b' },
      { command: 'status', card: 'x', text: 'q', workspace: 'b' },
      { command: 'description', card: 'x', workspace: 'b' },
      { command: 'describe', card: 'x', description: 'd', workspace: 'b' }
    ]
    for (const command of commands) void relay.handle({ v: 1, cardId: 'c1', ...command })
    expect(sent.map((s) => s.command)).toEqual(commands)
  })
})

describe('BoardRelay: create with a worktree (#69 D10)', () => {
  it('forwards worktree and branch', () => {
    const commands: BoardCommand[] = [
      { command: 'create', column: 'T', title: 'x', worktree: true },
      { command: 'create', column: 'T', title: 'x', worktree: true, branch: 'port-x' }
    ]
    for (const command of commands) void relay.handle({ v: 1, cardId: 'c1', ...command })
    expect(sent.map((s) => s.command)).toEqual(commands)
  })
})

describe('BoardRelay: the commands that drive the board and the app (#81 D13, D17–D23)', () => {
  it('forwards each with its fields', () => {
    const commands: BoardCommand[] = [
      { command: 'guide' },
      { command: 'start', card: 'x', workspace: 'b' },
      { command: 'open', card: 'x' },
      { command: 'send', card: 'x', text: 'go on' },
      { command: 'wait', card: 'x', timeout: 5 },
      { command: 'wait', card: 'x' },
      { command: 'reply', card: 'x' },
      { command: 'terminal', line: 'printf ready', workspace: 'b', show: true },
      { command: 'shell', action: 'list', format: 'text', workspace: 'b' },
      {
        command: 'shell',
        action: 'create',
        name: 'Tests',
        line: 'npm test',
        workspace: 'b',
        trigger: true,
        autostart: true,
        start: true
      },
      { command: 'palette', action: 'list' },
      { command: 'palette', action: 'run', label: 'Agent setup' }
    ]
    for (const command of commands) void relay.handle({ v: 1, cardId: 'c1', ...command })
    expect(sent.map((s) => s.command)).toEqual(commands)
  })
})

describe('BoardRelay: the message board (#85 D5, D7)', () => {
  it('forwards post and messages with their fields', () => {
    const commands: BoardCommand[] = [
      { command: 'post', text: 'Add login', kind: 'plan', files: ['src/a.ts'] },
      { command: 'post', text: 'x' },
      { command: 'messages', format: 'json', all: true, allTime: true, new: true },
      { command: 'messages', format: 'text' }
    ]
    for (const command of commands) void relay.handle({ v: 1, cardId: 'c1', ...command })
    expect(sent.map((s) => s.command)).toEqual(commands)
  })
})

describe('BoardRelay: messages --guide (#85 D21)', () => {
  it('forwards the guide flag', () => {
    const command: BoardCommand = { command: 'messages', format: 'text', guide: true }
    void relay.handle({ v: 1, cardId: 'c1', ...command })
    expect(sent.map((s) => s.command)).toEqual([command])
  })
})

describe('BoardRelay: per-command timeouts (#81 D17, D20)', () => {
  it('waits for each request as long as its command needs, by default', async () => {
    const perCommand = new BoardRelay<Win>(
      (cardId) => owners.get(cardId),
      (owner, requestId, cardId, command) => sent.push({ owner, requestId, cardId, command })
    )
    const settled: string[] = []
    const track = (name: string, reply: Promise<unknown>): void => {
      void reply.then(() => settled.push(name))
    }
    track('move', perCommand.handle(request))
    track('wait', perCommand.handle({ v: 1, cardId: 'c1', command: 'wait', card: 'x', timeout: 5 }))
    track('start', perCommand.handle({ v: 1, cardId: 'c1', command: 'start', card: 'x' }))
    await vi.advanceTimersByTimeAsync(4000)
    expect(settled).toEqual(['move'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(settled).toEqual(['move', 'wait'])
    await vi.advanceTimersByTimeAsync(55_000)
    expect(settled).toEqual(['move', 'wait', 'start'])
  })
})
