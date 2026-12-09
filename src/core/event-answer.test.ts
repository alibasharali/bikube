import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerBoardCommand, answerBoardRequest } from './board-answer'
import { parseBoardArgs } from './board-args'
import { boardShellEnv } from './board-env'
import { INVALID_REQUEST, parseRequestLine, serializeRequest } from './board-protocol'
import { NOT_AN_EVENT_RUN, type EventAnswers, type PostedNotification } from './event-answer'
import { eventGuide } from './event-guide'
import { validateEventsFile, type WorkspaceEvent } from './events'
import { LocalFileStore } from './local-file-store'
import { openTerminals } from './open-terminals'
import { orchestratorGuide } from './orchestrator-guide'
import { InMemoryWorkspaceStore, type Card, type Workspace } from './workspace-store'

const card = (id: string, host?: string): Card => ({
  id,
  columnId: 'todo',
  title: id,
  directory: '/tmp/proj',
  ...(host !== undefined && { host }),
  startup: { kind: 'claude' },
  agentSessionId: 'x',
  claudeStarted: false,
  startedAgents: []
})

const workspace = (id: string, cards: Card[], host?: string): Workspace => ({
  id,
  name: id === 'w1' ? 'Proj' : id,
  directory: '/tmp/proj',
  ...(host !== undefined && { host }),
  columns: [{ id: 'todo', name: 'Todo' }],
  cards,
  nextCardNumber: 1,
  defaultStartup: { kind: 'claude' },
  shells: [],
  worktreeSetup: ''
})

const setup = (): InMemoryWorkspaceStore =>
  new InMemoryWorkspaceStore({
    initialState: {
      workspaces: [
        workspace('w1', [card('c1')]),
        workspace('w2', [card('remote', 'host')], 'host')
      ],
      activeId: 'w1'
    }
  })

const EVENT: WorkspaceEvent = {
  id: '11111111-2222-4333-8444-555555555555',
  name: 'Nightly review',
  prompt: 'Review the open pull requests.',
  schedule: '0 9 * * *',
  agent: 'claude',
  enabled: true,
  createdAt: 1,
  runs: []
}

const ask = (
  store: InMemoryWorkspaceStore,
  cardId: string,
  argv: string[],
  events: EventAnswers
): ReturnType<typeof answerBoardRequest> => {
  const args = parseBoardArgs(argv)
  if (args.kind !== 'command') throw new Error(`not a command: ${argv.join(' ')}`)
  const noop = (): void => {}
  return answerBoardRequest(
    store,
    cardId,
    args.command,
    () => true,
    noop,
    noop,
    noop,
    noop,
    undefined,
    noop,
    {},
    {},
    events
  )
}

describe('board notify', () => {
  it('parses a title, a message and buttons, in any order', () => {
    expect(
      parseBoardArgs([
        'notify',
        '--button',
        'Run',
        'npm run dev',
        '--tone',
        'success',
        'Ready',
        'Try it.',
        '--button',
        'Diff',
        'git diff'
      ])
    ).toEqual({
      kind: 'notify',
      title: 'Ready',
      body: 'Try it.',
      tone: 'success',
      buttons: [
        { label: 'Run', command: 'npm run dev' },
        { label: 'Diff', command: 'git diff' }
      ]
    })
    expect(parseBoardArgs(['notify', 'Ready', '-'])).toEqual({
      kind: 'notify',
      title: 'Ready',
      stdin: true,
      buttons: []
    })
    expect(parseBoardArgs(['notify']).kind).toBe('usage')
    expect(parseBoardArgs(['notify', '--button', 'Run', 'Ready']).kind).toBe('usage')
    expect(parseBoardArgs(['notify', 'a', 'b', 'c']).kind).toBe('usage')
  })

  it('travels the protocol, and a malformed one is refused', () => {
    const line = serializeRequest('c1', {
      command: 'notify',
      title: 'Ready',
      body: 'Try it.',
      tone: 'warning',
      buttons: [{ label: 'Run', command: 'npm run dev' }]
    })
    expect(parseRequestLine(line)).toEqual({
      ok: true,
      request: {
        v: 1,
        cardId: 'c1',
        command: 'notify',
        title: 'Ready',
        body: 'Try it.',
        tone: 'warning',
        buttons: [{ label: 'Run', command: 'npm run dev' }]
      }
    })
    const bad = (extra: object): string =>
      JSON.stringify({ v: 1, cardId: 'c1', command: 'notify', title: 't', ...extra })
    for (const extra of [
      { tone: 'loud' },
      { buttons: 'x' },
      { buttons: [{ label: 'a' }] },
      { buttons: Array.from({ length: 6 }, () => ({ label: 'a', command: 'b' })) },
      { card: '.' }
    ]) {
      expect(parseRequestLine(bad(extra))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })

  it('posts with the calling terminal’s workspace and title, and prints the id', () => {
    const store = setup()
    const posted: PostedNotification[] = []
    const reply = answerBoardRequest(
      store,
      'c1',
      {
        command: 'notify',
        title: ' Ready ',
        body: 'Try it.',
        buttons: [{ label: 'Run', command: 'npm run dev' }]
      },
      () => true,
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {},
      {},
      {
        notify: (n) => {
          posted.push(n)
          return 'n-1'
        }
      }
    )
    expect(reply).toEqual({ ok: true, output: 'n-1\n' })
    expect(posted).toEqual([
      {
        title: 'Ready',
        body: 'Try it.',
        tone: 'info',
        buttons: [{ label: 'Run', command: 'npm run dev' }],
        workspaceId: 'w1',
        workspace: 'Proj',
        source: 'c1',
        terminalId: 'c1'
      }
    ])
  })

  it('is refused for an SSH card, a bad draft and outside the app’s own answer', () => {
    const store = setup()
    const notify = { command: 'notify' as const, title: 'x' }
    const run = (cardId: string, command: typeof notify): unknown =>
      answerBoardRequest(
        store,
        cardId,
        command,
        () => true,
        () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {},
        {},
        { notify: () => 'id' }
      )
    expect(run('remote', notify)).toEqual({ ok: false, error: INVALID_REQUEST })
    expect(run('c1', { command: 'notify', title: ' ' })).toEqual({
      ok: false,
      error: 'board: a notification needs a title'
    })
    expect(
      answerBoardCommand(
        store,
        'c1',
        notify,
        () => true,
        () => {}
      )
    ).toEqual({ ok: false, error: 'board: notifications and events are not available' })
  })
})

describe('board events and board event', () => {
  const answers = (over: Partial<EventAnswers> = {}): EventAnswers => ({
    events: () => [EVENT],
    running: () => false,
    now: () => new Date(2026, 2, 10, 8).getTime(),
    ...over
  })

  it('parses its forms', () => {
    expect(parseBoardArgs(['events', '--json'])).toEqual({
      kind: 'command',
      command: { command: 'events', format: 'json' }
    })
    expect(parseBoardArgs(['event', 'done', 'All green'])).toEqual({
      kind: 'command',
      command: { command: 'event', action: 'done', text: 'All green' }
    })
    expect(parseBoardArgs(['event', 'failed'])).toEqual({
      kind: 'command',
      command: { command: 'event', action: 'failed', text: '' }
    })
    expect(parseBoardArgs(['event', 'run', 'Nightly review'])).toEqual({
      kind: 'command',
      command: { command: 'event', action: 'run', name: 'Nightly review' }
    })
    for (const argv of [['event'], ['event', 'run'], ['event', 'stop', 'x'], ['events', 'x']]) {
      expect(parseBoardArgs(argv).kind).toBe('usage')
    }
  })

  it('travels the protocol', () => {
    for (const command of [
      { command: 'events', format: 'text' },
      { command: 'event', action: 'done', text: 'ok' },
      { command: 'event', action: 'run', name: 'Nightly review' }
    ] as const) {
      const parsed = parseRequestLine(serializeRequest('c1', command))
      expect(parsed).toEqual({ ok: true, request: { v: 1, cardId: 'c1', ...command } })
    }
    const bad = JSON.stringify({ v: 1, cardId: 'c1', command: 'event', action: 'run', text: 'x' })
    expect(parseRequestLine(bad)).toEqual({ ok: false, error: INVALID_REQUEST })
  })

  it('lists the workspace’s events', () => {
    expect(ask(setup(), 'c1', ['events'], answers())).toEqual({
      ok: true,
      output: `${EVENT.id}  Nightly review  [0 9 * * *]  on  never ran\n`
    })
  })

  it('runs an event by name in any case or by id, once', () => {
    const started: string[] = []
    const run = (workspaceId: string, eventId: string): boolean => {
      started.push(`${workspaceId} ${eventId}`)
      return true
    }
    expect(ask(setup(), 'c1', ['event', 'run', 'nightly REVIEW'], answers({ run }))).toEqual({
      ok: true,
      output: 'Nightly review started\n'
    })
    expect(started).toEqual([`w1 ${EVENT.id}`])
    expect(
      ask(setup(), 'c1', ['event', 'run', EVENT.id], answers({ run, running: () => true }))
    ).toEqual({ ok: true, output: 'Nightly review is already running\n' })
    expect(ask(setup(), 'c1', ['event', 'run', 'Other'], answers({ run }))).toEqual({
      ok: false,
      error: 'board: no event "Other" in this workspace'
    })
    expect(started).toHaveLength(1)
  })

  it('ends a run from its own terminal only', () => {
    const finished: unknown[] = []
    const finish: EventAnswers['finish'] = (terminalId, outcome, summary) => {
      finished.push([terminalId, outcome, summary])
      return terminalId === 'c1'
    }
    const store = setup()
    expect(ask(store, 'c1', ['event', 'done', ' All\ngreen '], answers({ finish }))).toEqual({
      ok: true
    })
    expect(finished).toEqual([['c1', 'done', 'All green']])
    store.createCard('w1', 'todo', 'other')
    const other = store.getState().workspaces[0].cards[1].id
    expect(ask(store, other, ['event', 'failed', 'x'], answers({ finish }))).toEqual({
      ok: false,
      error: NOT_AN_EVENT_RUN
    })
  })
})

describe('a run’s terminal', () => {
  it('is a temporary shell with an event id, out of the sidebar until opened', () => {
    const store = setup()
    const added = store.createTemporaryShell('w1', 'claude', {
      name: 'Event: Nightly review',
      event: EVENT.id
    })
    expect(added.ok && added.value).toMatchObject({
      name: 'Event: Nightly review',
      temporary: true,
      event: EVENT.id
    })
    const id = added.ok ? added.value.id : ''
    expect(id.startsWith('event:')).toBe(true)
    const rows = (opened: boolean): string[] =>
      openTerminals(
        store.getState().workspaces,
        () => true,
        () => undefined,
        () => opened
      ).map((row) => row.cardId)
    expect(rows(false)).not.toContain(id)
    expect(rows(true)).toContain(id)
  })

  it('gets BIKUBE_EVENT in its shell, and no other terminal does', () => {
    const env = (cardId: string): Record<string, string> =>
      boardShellEnv({
        cardId,
        socketPath: '/s',
        binDir: '/app/bin',
        executable: '/app/bikube',
        cliPath: '/app/cli.js',
        path: '/usr/bin'
      })
    expect(env('event:abc').BIKUBE_EVENT).toBe('1')
    expect(env('abc').BIKUBE_EVENT).toBeUndefined()
    expect(env('event:abc').BIKUBE_ORCHESTRATOR).toBeUndefined()
  })

  it('reads its own guide from board guide: the task, how a run ends, then the reference', () => {
    const store = setup()
    const reply = answerBoardCommand(
      store,
      'c1',
      { command: 'guide' },
      () => true,
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        instructions: () => 'Orchestrator only.',
        eventRun: (id) => (id === 'c1' ? { event: EVENT, startedAt: 'today' } : undefined)
      }
    )
    const output = reply.ok ? (reply.output ?? '') : ''
    expect(output).toContain('You are running as the scheduled event "Nightly review"')
    expect(output).toContain('(Every day at 09:00,\ncron 0 9 * * *); this run started today.')
    expect(output).toContain('## This run\n\nReview the open pull requests.\n')
    expect(output).toContain("board event done '<one-line result>'")
    expect(output).toContain('## What Bikube has')
    expect(output).toContain('- board notify [--tone')
    // The Orchestrator's own introduction and the user's orchestrator instructions stay out.
    expect(output).not.toContain('You are the Orchestrator')
    expect(output).not.toContain('Orchestrator only.')
    expect(output).not.toContain('\\')
  })

  it('keeps the whole guide when it has no reference heading', () => {
    const guide = eventGuide({
      event: EVENT,
      workspace: 'Proj',
      folder: '/x',
      orchestratorGuide: 'plain text',
      startedAt: 'today'
    })
    expect(guide.endsWith('plain text')).toBe(true)
    expect(orchestratorGuide('Proj', '/x', '', false)).toContain('board notify')
  })
})

describe('LocalFileStore', () => {
  it('writes the validated value 0600 and reads it back; a bad file reads as empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bikube-local-'))
    const store = new LocalFileStore({ dir, file: 'e.json', validate: validateEventsFile, fs })
    expect(store.read()).toEqual({ version: 1, workspaces: {} })
    expect(store.save({ version: 1, workspaces: { w1: [EVENT, 'junk'] } })).toBe(true)
    expect(store.read()).toEqual({ version: 1, workspaces: { w1: [EVENT] } })
    expect(JSON.parse(readFileSync(join(dir, 'e.json'), 'utf8')).workspaces.w1).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'e.json')).mode & 0o777).toBe(0o600)
    }
    writeFileSync(join(dir, 'e.json'), '{not json')
    expect(store.read()).toEqual({ version: 1, workspaces: {} })
  })
})
