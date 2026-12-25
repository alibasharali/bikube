import { describe, expect, it } from 'vitest'
import type { BoardCommand } from './board-args'
import {
  ANSWER_TIMEOUT_MS,
  answerTimeoutMs,
  BOARD_PROTOCOL_VERSION,
  INVALID_REQUEST,
  MAX_FIELD_BYTES,
  MAX_REQUEST_LINE_BYTES,
  parseReplyLine,
  parseRequestLine,
  relayTimeoutMs,
  serializeReply,
  serializeRequest,
  START_WAIT_MS
} from './board-protocol'

const move = { v: 1, cardId: 'c1', command: 'move', card: '.', column: 'Done' }
const status = { v: 1, cardId: 'c1', command: 'status', card: 'api', text: 'running tests' }
const line = (value: unknown): string => JSON.stringify(value)

describe('serializeRequest / parseRequestLine', () => {
  it('round-trips a move and a status as one JSON line', () => {
    const m = serializeRequest('c1', { command: 'move', card: '.', column: 'Done' })
    expect(m).toBe(`${line(move)}\n`)
    expect(parseRequestLine(m.trimEnd())).toEqual({ ok: true, request: move })
    const s = serializeRequest('c1', { command: 'status', card: 'api', text: 'running tests' })
    expect(s).toBe(`${line(status)}\n`)
    expect(parseRequestLine(s)).toEqual({ ok: true, request: status })
  })

  it('round-trips a list, a create and a rename; a list takes only text or json', () => {
    for (const command of [
      { command: 'list', format: 'json' },
      { command: 'create', column: 'Backlog', title: 'Fix login' },
      { command: 'rename', card: '.', title: 'New' }
    ] as const) {
      const sent = serializeRequest('c1', command)
      expect(parseRequestLine(sent)).toEqual({
        ok: true,
        request: { v: 1, cardId: 'c1', ...command }
      })
    }
    expect(parseRequestLine(line({ v: 1, cardId: 'c1', command: 'list', format: 'xml' }))).toEqual({
      ok: false,
      error: INVALID_REQUEST
    })
    expect(
      parseRequestLine(line({ v: 1, cardId: 'c1', command: 'create', column: 'B', title: 1 }))
    ).toEqual({ ok: false, error: INVALID_REQUEST })
  })

  it('carries a reply output both ways', () => {
    const reply = serializeReply({ ok: true, output: 'c-new\n' })
    expect(parseReplyLine(reply.trimEnd())).toEqual({ ok: true, output: 'c-new\n' })
    expect(parseReplyLine(line({ ok: true, output: 3 }))).toBeNull()
  })

  it('round-trips a session, and rejects one that is not a UUID', () => {
    const s = serializeRequest('c1', {
      command: 'session',
      card: '.',
      session: '6f1c1b1e-2f0e-4a59-9a43-0d6c4b0f1a11'
    })
    const session = {
      v: 1,
      cardId: 'c1',
      command: 'session',
      card: '.',
      session: '6f1c1b1e-2f0e-4a59-9a43-0d6c4b0f1a11'
    }
    expect(s).toBe(`${line(session)}\n`)
    expect(parseRequestLine(s)).toEqual({ ok: true, request: session })
    expect(parseRequestLine(line({ ...session, session: 'x' })).ok).toBe(false)
  })

  it('round-trips a setup ok and failed, and rejects any other result (#39 D4)', () => {
    for (const result of ['ok', 'failed'] as const) {
      const s = serializeRequest('c1', { command: 'setup', card: '.', result })
      const setup = { v: 1, cardId: 'c1', command: 'setup', card: '.', result }
      expect(s).toBe(`${line(setup)}\n`)
      expect(parseRequestLine(s)).toEqual({ ok: true, request: setup })
    }
    const bad = { v: 1, cardId: 'c1', command: 'setup', card: '.', result: 'done' }
    expect(parseRequestLine(line(bad))).toEqual({ ok: false, error: INVALID_REQUEST })
  })

  describe('usage (#50 D5)', () => {
    const usage = {
      input: 1010,
      output: 700,
      cacheWrite: 2000,
      cacheRead: 3000,
      tokens: 6710,
      context: 3010,
      model: 'claude-sonnet-4-5'
    }
    const request = (u: unknown): Record<string, unknown> => ({
      v: 1,
      cardId: 'c1',
      command: 'usage',
      card: '.',
      usage: u
    })

    it('round-trips a usage, with or without a model', () => {
      const s = serializeRequest('c1', { command: 'usage', card: '.', usage })
      expect(s).toBe(`${line(request(usage))}\n`)
      expect(parseRequestLine(s)).toEqual({ ok: true, request: request(usage) })
      const unknown = { ...usage, model: null }
      expect(parseRequestLine(line(request(unknown)))).toEqual({
        ok: true,
        request: request(unknown)
      })
      const zero = { ...unknown, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0 }
      expect(parseRequestLine(line(request({ ...zero, context: 0 })))).toEqual({
        ok: true,
        request: request({ ...zero, context: 0 })
      })
    })

    it('rejects a negative, fractional, unsafe or mistyped count', () => {
      for (const key of ['input', 'output', 'cacheWrite', 'cacheRead', 'tokens', 'context']) {
        for (const bad of [-1, 1.5, 2 ** 53, '5', null, undefined]) {
          expect(parseRequestLine(line(request({ ...usage, [key]: bad })))).toEqual({
            ok: false,
            error: INVALID_REQUEST
          })
        }
      }
    })

    it('rejects a cost and a model that is not a short string or null', () => {
      for (const bad of [
        { ...usage, cost: 0.5 },
        { ...usage, model: 'm'.repeat(201) },
        { ...usage, model: 5 },
        { ...usage, extra: 1 },
        [],
        null,
        'usage'
      ]) {
        expect(parseRequestLine(line(request(bad)))).toEqual({ ok: false, error: INVALID_REQUEST })
      }
      const noModel: Record<string, unknown> = { ...usage }
      delete noModel.model
      expect(parseRequestLine(line(request(noModel)))).toEqual({
        ok: false,
        error: INVALID_REQUEST
      })
      expect(parseRequestLine(line({ ...request(usage), extra: 'x' }))).toEqual({
        ok: false,
        error: INVALID_REQUEST
      })
      expect(parseRequestLine(line(request({ ...usage, model: 'm'.repeat(200) })))).toMatchObject({
        ok: true
      })
    })
  })

  it('round-trips an activity, still version 1 (#31 D12)', () => {
    const a = serializeRequest('c1', { command: 'activity', card: '.', activity: 'working' })
    const activity = { v: 1, cardId: 'c1', command: 'activity', card: '.', activity: 'working' }
    expect(a).toBe(`${line(activity)}\n`)
    expect(parseRequestLine(a)).toEqual({ ok: true, request: activity })
    const none = { ...activity, activity: 'none' }
    expect(parseRequestLine(line(none))).toEqual({ ok: true, request: none })
  })

  it('rejects an activity request with another value or other fields (#31 D12)', () => {
    const activity = { v: 1, cardId: 'c1', command: 'activity', card: '.', activity: 'waiting' }
    const bad: unknown[] = [
      { ...activity, activity: 'busy' },
      { ...activity, activity: 'Waiting' },
      { ...activity, activity: 1 },
      { v: 1, cardId: 'c1', command: 'activity', card: '.' },
      { ...activity, text: 'x' },
      { ...status, command: 'activity' }
    ]
    for (const value of bad) {
      expect(parseRequestLine(line(value))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })

  it('round-trips a description and a describe; a describe needs its text (#69 D5)', () => {
    const description = { command: 'description', card: '.' } as const
    expect(parseRequestLine(serializeRequest('c1', description))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c1', ...description }
    })
    for (const text of ['# Goal\nFix "it" \\ now 🎉', '']) {
      const describe = { command: 'describe', card: 'api', description: text } as const
      expect(parseRequestLine(serializeRequest('c1', describe))).toEqual({
        ok: true,
        request: { v: 1, cardId: 'c1', ...describe }
      })
    }
    for (const bad of [
      { v: 1, cardId: 'c1', command: 'describe', card: '.' },
      { v: 1, cardId: 'c1', command: 'describe', card: '.', description: 7 },
      { v: 1, cardId: 'c1', command: 'description', card: '.', description: 'x' }
    ]) {
      expect(parseRequestLine(line(bad))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })

  it('carries a 100,000-character multi-byte description whole (#69 AC14)', () => {
    const text = '🎉é'.repeat(50_000)
    const request = serializeRequest('c1', { command: 'describe', card: '.', description: text })
    expect(parseRequestLine(request)).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c1', command: 'describe', card: '.', description: text }
    })
  })

  it('is version 1 with a 512 KiB line limit (#69 D5)', () => {
    expect(BOARD_PROTOCOL_VERSION).toBe(1)
    expect(MAX_REQUEST_LINE_BYTES).toBe(512 * 1024)
  })

  it('rejects invalid JSON and non-objects', () => {
    for (const bad of ['hello', '', '{', 'null', '[]', '1', '"move"']) {
      expect(parseRequestLine(bad)).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })

  it('rejects another version', () => {
    expect(parseRequestLine('{"v":2}')).toEqual({ ok: false, error: INVALID_REQUEST })
    expect(parseRequestLine(line({ ...move, v: 2 }))).toEqual({ ok: false, error: INVALID_REQUEST })
    expect(parseRequestLine(line({ ...move, v: '1' }))).toEqual({
      ok: false,
      error: INVALID_REQUEST
    })
  })

  it('rejects missing, mistyped and extra fields and unknown commands', () => {
    const bad: unknown[] = [
      { v: 1, cardId: 'c1', command: 'move', card: '.' },
      { v: 1, command: 'move', card: '.', column: 'Done' },
      { ...move, cardId: 7 },
      { ...move, card: null },
      { ...move, column: ['Done'] },
      { v: 1, cardId: 'c1', command: 'status', card: '.' },
      { ...status, text: 1 },
      { ...status, column: 'Done' },
      { ...move, text: 'x' },
      { ...move, command: 'frob' },
      { ...move, command: 'MOVE' }
    ]
    for (const value of bad) {
      expect(parseRequestLine(line(value))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })

  it('rejects a line over 512 KiB, counted in UTF-8 bytes', () => {
    // Only a description may fill the line (#69 D5); other fields stop at 8 KiB.
    const describe = { v: 1, cardId: 'c1', command: 'describe', card: '.' }
    const fits = { ...describe, description: '' }
    const room = MAX_REQUEST_LINE_BYTES - line(fits).length
    expect(parseRequestLine(line({ ...describe, description: 'a'.repeat(room) })).ok).toBe(true)
    expect(parseRequestLine(line({ ...describe, description: 'a'.repeat(room + 1) }))).toEqual({
      ok: false,
      error: 'board: request too long'
    })
    // 'é' is two bytes: half as many characters already go over.
    expect(
      parseRequestLine(line({ ...describe, description: 'é'.repeat(Math.floor(room / 2) + 1) })).ok
    ).toBe(false)
    expect(parseRequestLine('x'.repeat(513 * 1024))).toEqual({
      ok: false,
      error: 'board: request too long'
    })
  })

  it('refuses any field but a description over 8 KiB in UTF-8 bytes, as before #69', () => {
    const limit = MAX_FIELD_BYTES
    expect(limit).toBe(8 * 1024)
    const at = 'a'.repeat(limit)
    const over = 'a'.repeat(limit + 1)
    // 'é' is two bytes: half the characters plus one go over.
    const overWide = 'é'.repeat(limit / 2 + 1)
    const requests = (value: string): Record<string, unknown>[] => [
      { v: 1, cardId: 'c1', command: 'rename', card: '.', title: value },
      { v: 1, cardId: 'c1', command: 'create', column: 'Todo', title: value },
      { v: 1, cardId: 'c1', command: 'create', column: value, title: 'x' },
      { v: 1, cardId: 'c1', command: 'create', column: 'Todo', title: 'x', workspace: value },
      {
        v: 1,
        cardId: 'c1',
        command: 'create',
        column: 'T',
        title: 'x',
        worktree: true,
        branch: value
      },
      { ...move, column: value },
      { ...move, card: value },
      { ...move, cardId: value },
      { ...status, text: value },
      { v: 1, cardId: 'c1', command: 'describe', card: '.', description: 'd', workspace: value }
    ]
    for (const value of requests(at)) expect(parseRequestLine(line(value)).ok).toBe(true)
    for (const bad of [over, overWide]) {
      for (const value of requests(bad)) {
        expect(parseRequestLine(line(value))).toEqual({
          ok: false,
          error: 'board: request too long'
        })
      }
    }
    // A description alone may be longer, in describe and create.
    const long = 'a'.repeat(100_000)
    expect(
      parseRequestLine(
        line({ v: 1, cardId: 'c1', command: 'describe', card: '.', description: long })
      ).ok
    ).toBe(true)
    expect(
      parseRequestLine(
        line({ v: 1, cardId: 'c1', command: 'create', column: 'T', title: 'x', description: long })
      ).ok
    ).toBe(true)
  })
})

describe('serializeReply / parseReplyLine', () => {
  it('writes and reads ok and error replies as one line', () => {
    expect(serializeReply({ ok: true })).toBe('{"ok":true}\n')
    expect(serializeReply({ ok: false, error: 'board: no card "x" in this workspace' })).toBe(
      '{"ok":false,"error":"board: no card \\"x\\" in this workspace"}\n'
    )
    expect(parseReplyLine('{"ok":true}')).toEqual({ ok: true })
    expect(parseReplyLine('{"ok":false,"error":"board: nope"}\n')).toEqual({
      ok: false,
      error: 'board: nope'
    })
  })

  it('returns null for anything that is not a reply', () => {
    for (const bad of [
      '',
      'hello',
      '{}',
      '{"ok":false}',
      '{"ok":false,"error":3}',
      '{"ok":"yes"}'
    ]) {
      expect(parseReplyLine(bad)).toBeNull()
    }
  })
})

describe('requests across workspaces (#69 D6–D8)', () => {
  it('round-trips workspaces, a workspace on the commands that take it, and create with agent and description', () => {
    for (const command of [
      { command: 'workspaces', format: 'json' },
      { command: 'workspaces', format: 'text' },
      { command: 'list', format: 'text', workspace: 'Beta' },
      { command: 'rename', card: 'x', title: 'Y', workspace: 'b' },
      { command: 'move', card: 'x', column: 'Done', workspace: 'b' },
      { command: 'status', card: 'x', text: 'q', workspace: 'b' },
      { command: 'description', card: 'x', workspace: 'b' },
      { command: 'describe', card: 'x', description: 'd', workspace: 'b' },
      {
        command: 'create',
        column: 'Todo',
        title: 'Port X',
        workspace: 'beta',
        agent: 'pi',
        description: '# Port\nDo X'
      }
    ] as const) {
      expect(parseRequestLine(serializeRequest('c1', command))).toEqual({
        ok: true,
        request: { v: 1, cardId: 'c1', ...command }
      })
    }
  })

  it('rejects a workspace where none is taken, a mistyped one, and an unknown agent', () => {
    const base = { v: 1, cardId: 'c1' }
    for (const value of [
      { ...base, command: 'workspaces', format: 'json', workspace: 'b' },
      { ...base, command: 'workspaces', format: 'yaml' },
      { ...base, command: 'workspaces' },
      { ...base, command: 'activity', card: '.', activity: 'none', workspace: 'b' },
      { ...base, command: 'session', card: '.', session: 'x', workspace: 'b' },
      { ...base, command: 'list', format: 'text', workspace: 3 },
      { ...base, command: 'create', column: 'T', title: 'x', agent: 'vim' },
      { ...base, command: 'create', column: 'T', title: 'x', agent: 'shell' },
      { ...base, command: 'create', column: 'T', title: 'x', description: 1 }
    ]) {
      expect(parseRequestLine(line(value))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })
})

describe('create with a worktree (#69 D10)', () => {
  it('round-trips worktree alone and with a branch', () => {
    for (const command of [
      { command: 'create', column: 'Todo', title: 'Port X', worktree: true },
      { command: 'create', column: 'Todo', title: 'Port X', worktree: true, branch: 'port-x' }
    ] as const) {
      expect(parseRequestLine(serializeRequest('c1', command))).toEqual({
        ok: true,
        request: { v: 1, cardId: 'c1', ...command }
      })
    }
  })

  it('rejects a worktree other than true, a branch without it, and either on another command', () => {
    const base = { v: 1, cardId: 'c1' }
    for (const value of [
      { ...base, command: 'create', column: 'T', title: 'x', worktree: 'yes' },
      { ...base, command: 'create', column: 'T', title: 'x', worktree: false },
      { ...base, command: 'create', column: 'T', title: 'x', branch: 'b' },
      { ...base, command: 'create', column: 'T', title: 'x', worktree: true, branch: 3 },
      { ...base, command: 'rename', card: '.', title: 'x', worktree: true },
      { ...base, command: 'move', card: '.', column: 'x', branch: 'b' }
    ]) {
      expect(parseRequestLine(line(value))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })
})

describe('requests that drive the board and the app (#81 D13, D17–D23)', () => {
  const roundTrip = (command: BoardCommand): ReturnType<typeof parseRequestLine> =>
    parseRequestLine(serializeRequest('orchestrator:w1', command))

  it('round-trips each of them', () => {
    const commands: BoardCommand[] = [
      { command: 'guide' },
      { command: 'start', card: 'X' },
      { command: 'start', card: 'X', workspace: 'B' },
      { command: 'open', card: 'X', workspace: 'B' },
      { command: 'send', card: 'X', text: 'go on' },
      { command: 'wait', card: 'X' },
      { command: 'wait', card: 'X', timeout: 5 },
      { command: 'reply', card: 'X' },
      { command: 'close', card: 'X', workspace: 'B' },
      { command: 'turns', card: 'X' },
      { command: 'turns', card: 'X', last: 3, workspace: 'B' },
      { command: 'screen', card: 'X', lines: 200 },
      { command: 'terminal', line: 'printf ready' },
      { command: 'terminal', line: 'exec sleep 60', workspace: 'B', show: true },
      { command: 'shell', action: 'list', format: 'json', workspace: 'B' },
      { command: 'shell', action: 'create', name: 'Dev' },
      {
        command: 'shell',
        action: 'create',
        name: 'Tests',
        line: 'npm test',
        workspace: 'B',
        trigger: true,
        autostart: true,
        start: true
      },
      { command: 'palette', action: 'list' },
      { command: 'palette', action: 'run', label: 'Agent setup' }
    ]
    for (const command of commands) {
      expect(roundTrip(command)).toEqual({
        ok: true,
        request: { v: 1, cardId: 'orchestrator:w1', ...command }
      })
    }
  })

  it('rejects a wrong timeout, show, action or label, and fields another command takes', () => {
    const raw = (value: object): string => JSON.stringify({ v: 1, cardId: 'c1', ...value })
    for (const value of [
      { command: 'guide', card: 'x' },
      { command: 'wait', card: 'X', timeout: 0 },
      { command: 'wait', card: 'X', timeout: 3601 },
      { command: 'wait', card: 'X', timeout: '5' },
      { command: 'terminal', line: 'x', show: false },
      { command: 'terminal', line: 'x', show: 'yes' },
      { command: 'shell', action: 'list' },
      { command: 'shell', action: 'list', format: 'text', name: 'x' },
      { command: 'shell', action: 'create' },
      { command: 'shell', action: 'create', name: 'x', start: 'yes' },
      { command: 'shell', action: 'delete', name: 'x' },
      { command: 'palette', action: 'go' },
      { command: 'palette', action: 'list', label: 'x' },
      { command: 'palette', action: 'run' },
      { command: 'reply', card: 'X', workspace: 'B' },
      { command: 'send', card: 'X', text: 'x', workspace: 'B' },
      { command: 'start', card: 'X', timeout: 5 },
      { command: 'turns', card: 'X', last: 0 },
      { command: 'turns', card: 'X', last: 21 },
      { command: 'screen', card: 'X', lines: 2001 },
      { command: 'screen', card: 'X', last: 3 }
    ]) {
      expect(parseRequestLine(raw(value))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })
})

describe('no token (#81 D16)', () => {
  it('takes no token field: the Orchestrator speaks as any card does', () => {
    expect(parseRequestLine(line({ ...move, token: 'ab'.repeat(32) }))).toEqual({
      ok: false,
      error: INVALID_REQUEST
    })
  })
})

describe('per-command answer timeouts (#81 D17, D20)', () => {
  it("gives most commands #9's 5 s, and the relay 1 s less", () => {
    const move: BoardCommand = { command: 'move', card: '.', column: 'Done' }
    expect(answerTimeoutMs(move)).toBe(ANSWER_TIMEOUT_MS)
    expect(relayTimeoutMs(move)).toBe(ANSWER_TIMEOUT_MS - 1000)
  })

  it("waits for a wait's timeout plus 5 s, 600 s by default", () => {
    expect(answerTimeoutMs({ command: 'wait', card: 'x', timeout: 5 })).toBe(10_000)
    expect(answerTimeoutMs({ command: 'wait', card: 'x' })).toBe(605_000)
    expect(relayTimeoutMs({ command: 'wait', card: 'x', timeout: 3600 })).toBe(3_604_000)
  })

  it('never trusts an unbounded timeout: capped at 3600 s', () => {
    expect(answerTimeoutMs({ command: 'wait', card: 'x', timeout: 1e9 })).toBe(3_605_000)
    expect(answerTimeoutMs({ command: 'wait', card: 'x', timeout: NaN })).toBe(605_000)
  })

  it('gives start, open and terminal room for a 60 s start', () => {
    for (const command of [
      { command: 'start', card: 'x' },
      { command: 'open', card: 'x' },
      { command: 'terminal', line: 'ls' },
      { command: 'shell', action: 'create', name: 'x', start: true }
    ] as const) {
      expect(answerTimeoutMs(command)).toBe(65_000)
      expect(relayTimeoutMs(command)).toBeGreaterThan(START_WAIT_MS)
      expect(relayTimeoutMs(command)).toBeLessThan(answerTimeoutMs(command))
    }
  })
})

describe("send's text (#81 D19)", () => {
  it('takes 100,000 multi-byte characters, past 8 KiB, but keeps 8 KiB for its card', () => {
    const text = '🎉é'.repeat(50_000)
    const sent = serializeRequest('o', { command: 'send', card: 'Review', text })
    expect(parseRequestLine(sent)).toEqual({
      ok: true,
      request: { v: 1, cardId: 'o', command: 'send', card: 'Review', text }
    })
    const long = serializeRequest('o', {
      command: 'send',
      card: 'x'.repeat(MAX_FIELD_BYTES + 1),
      text
    })
    expect(parseRequestLine(long)).toEqual({ ok: false, error: 'board: request too long' })
    const status = serializeRequest('o', {
      command: 'status',
      card: 'x',
      text: 'x'.repeat(MAX_FIELD_BYTES + 1)
    })
    expect(parseRequestLine(status)).toEqual({ ok: false, error: 'board: request too long' })
  })
})

describe('post and messages (#85 D5, D7)', () => {
  it('round-trips a post with its kind and files, and messages with its flags', () => {
    const post: BoardCommand = {
      command: 'post',
      text: 'Add login',
      kind: 'plan',
      files: ['src/a.ts', 'src/b.ts']
    }
    expect(parseRequestLine(serializeRequest('c', post))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c', ...post }
    })
    const plain: BoardCommand = { command: 'post', text: 'x' }
    expect(parseRequestLine(serializeRequest('c', plain))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c', ...plain }
    })
    const read: BoardCommand = {
      command: 'messages',
      format: 'json',
      all: true,
      allTime: true,
      new: true
    }
    expect(parseRequestLine(serializeRequest('c', read))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c', ...read }
    })
    expect(answerTimeoutMs(post)).toBe(ANSWER_TIMEOUT_MS)
  })

  it('refuses a bad kind, files, flags or a workspace', () => {
    const base = { v: 1, cardId: 'c', command: 'post', text: 'x' }
    for (const bad of [
      { ...base, kind: 'files' },
      { ...base, kind: 3 },
      { ...base, files: 'a' },
      { ...base, files: [1] },
      { ...base, files: Array.from({ length: 51 }, (_, i) => `f${i}`) },
      { ...base, files: ['x'.repeat(1025)] },
      { ...base, workspace: 'P' },
      { v: 1, cardId: 'c', command: 'messages', format: 'text', all: false },
      { v: 1, cardId: 'c', command: 'messages', format: 'yaml' },
      { v: 1, cardId: 'c', command: 'messages', format: 'text', workspace: 'P' }
    ]) {
      expect(parseRequestLine(line(bad))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })
})

describe('messages --guide (#85 D21)', () => {
  it('round-trips the guide flag, refusing anything but true', () => {
    const guide: BoardCommand = { command: 'messages', format: 'text', guide: true }
    expect(parseRequestLine(serializeRequest('c', guide))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c', ...guide }
    })
    expect(
      parseRequestLine(line({ v: 1, cardId: 'c', command: 'messages', format: 'text', guide: 1 }))
    ).toEqual({ ok: false, error: INVALID_REQUEST })
  })
})

describe('files (#85 D6)', () => {
  it('round-trips the changed files and their count, refusing a bad shape', () => {
    const files: BoardCommand = { command: 'files', card: '.', files: ['/r/a', '/r/b'], more: 3 }
    expect(parseRequestLine(serializeRequest('c', files))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c', ...files }
    })
    const base = { v: 1, cardId: 'c', command: 'files', card: '.', files: ['a'], more: 0 }
    for (const bad of [
      { ...base, files: [] },
      { ...base, files: Array.from({ length: 51 }, (_, i) => `f${i}`) },
      { ...base, files: ['x'.repeat(1025)] },
      { ...base, more: -1 },
      { ...base, more: 1.5 },
      { ...base, more: undefined },
      { ...base, card: undefined },
      { ...base, workspace: 'P' }
    ]) {
      expect(parseRequestLine(line(bad))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })
})
