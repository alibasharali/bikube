import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerWorkflows, ARCHITECTURE_RUN_ONLY, SYSTEM_RUN_NO_WORKFLOWS } from './workflow-answer'
import { answerBoardCommand, answerBoardRequest } from './board-answer'
import { parseBoardArgs } from './board-args'
import { boardShellEnv } from './board-env'
import { INVALID_REQUEST, parseRequestLine, serializeRequest } from './board-protocol'
import {
  NOT_A_WORKFLOW_RUN,
  type WorkflowAnswers,
  type PostedNotification
} from './workflow-answer'
import { workflowGuide } from './workflow-guide'
import { validateWorkflowsFile, type Workflow } from './workflows'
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

const WORKFLOW: Workflow = {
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
  workflows: WorkflowAnswers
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
    workflows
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
    ).toEqual({ ok: false, error: 'board: notifications and workflows are not available' })
  })
})

describe('board workflow', () => {
  const answers = (over: Partial<WorkflowAnswers> = {}): WorkflowAnswers => ({
    workflows: () => [WORKFLOW],
    running: () => false,
    now: () => new Date(2026, 2, 10, 8).getTime(),
    ...over
  })
  const command = (argv: string[]): unknown => {
    const args = parseBoardArgs(argv)
    return args.kind === 'command' ? args.command : args.kind
  }

  it('parses its actions, the action first or after the workflow', () => {
    expect(command(['workflow', 'list', '--json'])).toEqual({
      command: 'workflow',
      action: 'list',
      format: 'json'
    })
    expect(command(['workflow', 'show', 'Nightly review'])).toEqual({
      command: 'workflow',
      action: 'show',
      workflow: 'Nightly review'
    })
    const run = { command: 'workflow', action: 'run', workflow: 'abc', payload: 'fix-login' }
    expect(command(['workflow', 'run', 'abc', 'fix-login'])).toEqual(run)
    expect(command(['workflow', 'abc', 'run', 'fix-login'])).toEqual(run)
    expect(command(['workflow', 'abc', 'run'])).toEqual({
      command: 'workflow',
      action: 'run',
      workflow: 'abc'
    })
    expect(parseBoardArgs(['workflow', 'run', 'abc', '-'])).toEqual({
      kind: 'workflowStdin',
      field: 'payload',
      command: { command: 'workflow', action: 'run', workflow: 'abc' }
    })
    expect(command(['workflow', 'done', 'All green'])).toEqual({
      command: 'workflow',
      action: 'done',
      text: 'All green'
    })
    expect(command(['workflow', 'failed'])).toEqual({
      command: 'workflow',
      action: 'failed',
      text: ''
    })
    for (const action of ['enable', 'disable', 'delete']) {
      expect(command(['workflow', action, 'abc'])).toEqual({
        command: 'workflow',
        action,
        workflow: 'abc'
      })
    }
  })

  it('parses create with everything it takes', () => {
    expect(
      command([
        'workflow',
        'create',
        '--schedule',
        '0 9 * * 1-5',
        '--agent',
        'codex',
        '--catch-up',
        '--disabled',
        'PR sweep',
        'Check the PRs.'
      ])
    ).toEqual({
      command: 'workflow',
      action: 'create',
      name: 'PR sweep',
      prompt: 'Check the PRs.',
      schedule: '0 9 * * 1-5',
      agent: 'codex',
      catchUp: true,
      disabled: true
    })
    expect(parseBoardArgs(['workflow', 'create', 'Review', '-'])).toEqual({
      kind: 'workflowStdin',
      field: 'prompt',
      command: { command: 'workflow', action: 'create', name: 'Review', prompt: '-' }
    })
  })

  it.each([
    [['workflow']],
    [['workflow', 'run']],
    [['workflow', 'stop', 'x']],
    [['workflow', 'list', 'x']],
    [['workflow', 'show', 'x', '--json']],
    [['workflow', 'run', 'x', '--schedule', '* * * * *']],
    [['workflow', 'create', 'only-a-name']],
    // Only the user turns permission prompts off, in the Workflows tab.
    [['workflow', 'create', '--skip-permissions', 'a', 'b']],
    [['workflow', 'create', '--agent', 'vim', 'a', 'b']]
  ])('refuses %j', (argv) => {
    expect(parseBoardArgs(argv).kind).toBe('usage')
  })

  it('travels the protocol', () => {
    for (const sent of [
      { command: 'workflow', action: 'list', format: 'text' },
      { command: 'workflow', action: 'show', workflow: 'x' },
      { command: 'workflow', action: 'run', workflow: 'x', payload: 'p'.repeat(20_000) },
      { command: 'workflow', action: 'done', text: 'ok' },
      { command: 'workflow', action: 'delete', workflow: 'x' },
      {
        command: 'workflow',
        action: 'create',
        name: 'n',
        prompt: 'p'.repeat(20_000),
        schedule: '* * * * *',
        agent: 'claude',
        catchUp: true
      }
    ] as const) {
      const parsed = parseRequestLine(serializeRequest('c1', sent))
      expect(parsed).toEqual({ ok: true, request: { v: 1, cardId: 'c1', ...sent } })
    }
    const bad = (fields: object): string =>
      JSON.stringify({ v: 1, cardId: 'c1', command: 'workflow', ...fields })
    for (const fields of [
      { action: 'run', workflow: 'x', text: 'y' },
      { action: 'list' },
      { action: 'create', name: 'n' },
      { action: 'create', name: 'n', prompt: 'p', agent: 'vim' },
      { action: 'create', name: 'n', prompt: 'p', disabled: 'yes' },
      { action: 'create', name: 'n', prompt: 'p', skipPermissions: true },
      { action: 'stop', workflow: 'x' }
    ]) {
      expect(parseRequestLine(bad(fields))).toEqual({ ok: false, error: INVALID_REQUEST })
    }
  })

  it('lists the workspace’s workflows and shows one with its prompt', () => {
    expect(ask(setup(), 'c1', ['workflow', 'list'], answers())).toEqual({
      ok: true,
      output: `${WORKFLOW.id}  Nightly review  [0 9 * * *]  on  never ran\n`
    })
    const shown = ask(setup(), 'c1', ['workflow', 'show', 'nightly review'], answers())
    expect(shown).toMatchObject({ ok: true })
    const output = (shown as { output: string }).output
    expect(output).toContain(`id: ${WORKFLOW.id}\nname: Nightly review\nschedule: 0 9 * * *\n`)
    expect(output.endsWith('prompt:\nReview the open pull requests.\n')).toBe(true)
  })

  it('runs a workflow by name in any case or by id, with its payload, one run at a time', () => {
    const started: string[] = []
    const run = (workspaceId: string, workflowId: string, payload: string): boolean => {
      started.push(`${workspaceId} ${workflowId} ${payload}`)
      return true
    }
    expect(
      ask(setup(), 'c1', ['workflow', 'run', 'nightly REVIEW', 'fix-login\n'], answers({ run }))
    ).toEqual({ ok: true, output: 'Nightly review started\n' })
    expect(ask(setup(), 'c1', ['workflow', WORKFLOW.id, 'run'], answers({ run }))).toMatchObject({
      ok: true
    })
    expect(started).toEqual([`w1 ${WORKFLOW.id} fix-login`, `w1 ${WORKFLOW.id} `])
    expect(
      ask(setup(), 'c1', ['workflow', 'run', WORKFLOW.id], answers({ run, running: () => true }))
    ).toEqual({ ok: false, error: 'board: "Nightly review" is already running' })
    expect(ask(setup(), 'c1', ['workflow', 'run', 'Other'], answers({ run }))).toEqual({
      ok: false,
      error: 'board: no workflow "Other" in this workspace'
    })
    expect(
      ask(setup(), 'c1', ['workflow', 'run', WORKFLOW.id, 'x'.repeat(20_001)], answers({ run }))
    ).toEqual({ ok: false, error: 'board: the payload is over 20000 characters' })
    expect(started).toHaveLength(2)
  })

  it('creates a workflow from what create took, and answers with its id', () => {
    const created: unknown[] = []
    const create: WorkflowAnswers['create'] = (workspaceId, input) => {
      created.push([workspaceId, input])
      return input.name === 'Taken'
        ? { ok: false, field: 'name', message: 'A workflow with this name already exists' }
        : { ok: true, id: 'new-id' }
    }
    expect(
      ask(
        setup(),
        'c1',
        ['workflow', 'create', '--schedule', '0 9 * * *', '--catch-up', ' PR  sweep ', 'Check.'],
        answers({ create })
      )
    ).toEqual({ ok: true, output: 'new-id PR sweep\n' })
    expect(
      ask(setup(), 'c1', ['workflow', 'create', 'On demand', 'Do it.'], answers({ create }))
    ).toMatchObject({ ok: true })
    expect(created).toEqual([
      [
        'w1',
        {
          name: ' PR  sweep ',
          prompt: 'Check.',
          schedule: '0 9 * * *',
          agent: 'claude',
          enabled: true,
          skipPermissions: false,
          catchUp: true
        }
      ],
      [
        'w1',
        {
          name: 'On demand',
          prompt: 'Do it.',
          schedule: '',
          agent: 'claude',
          enabled: true,
          skipPermissions: false,
          catchUp: false
        }
      ]
    ])
    expect(ask(setup(), 'c1', ['workflow', 'create', 'Taken', 'x'], answers({ create }))).toEqual({
      ok: false,
      error: 'board: A workflow with this name already exists'
    })
  })

  it('turns a schedule on and off and deletes', () => {
    const calls: unknown[] = []
    const over = {
      setEnabled: (w: string, id: string, on: boolean) => void calls.push(['enabled', w, id, on]),
      remove: (w: string, id: string) => void calls.push(['remove', w, id])
    }
    for (const action of ['disable', 'enable', 'delete']) {
      expect(ask(setup(), 'c1', ['workflow', action, 'Nightly review'], answers(over))).toEqual({
        ok: true
      })
    }
    expect(calls).toEqual([
      ['enabled', 'w1', WORKFLOW.id, false],
      ['enabled', 'w1', WORKFLOW.id, true],
      ['remove', 'w1', WORKFLOW.id]
    ])
  })

  it('ends a run from its own terminal only', () => {
    const finished: unknown[] = []
    const finish: WorkflowAnswers['finish'] = (terminalId, outcome, summary) => {
      finished.push([terminalId, outcome, summary])
      return terminalId === 'c1'
    }
    const store = setup()
    expect(ask(store, 'c1', ['workflow', 'done', ' All\ngreen '], answers({ finish }))).toEqual({
      ok: true
    })
    expect(finished).toEqual([['c1', 'done', 'All green']])
    store.createCard('w1', 'todo', 'other')
    const other = store.getState().workspaces[0].cards[1].id
    expect(ask(store, other, ['workflow', 'failed', 'x'], answers({ finish }))).toEqual({
      ok: false,
      error: NOT_A_WORKFLOW_RUN
    })
  })
})

describe('a button’s Bikube action', () => {
  const create = (userAction: boolean): boolean | undefined => {
    const store = setup()
    const reply = answerBoardCommand(
      store,
      'orchestrator:w1',
      { command: 'create', column: 'Todo', title: 'From a button', description: 'Do it.' },
      () => true,
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      userAction ? { userAction: true } : {}
    )
    expect(reply).toMatchObject({ ok: true })
    return store.getState().workspaces[0].cards.find((c) => c.title === 'From a button')
      ?.orchestrated
  }

  it('creates a card that asks before starting, unlike the Orchestrator’s own', () => {
    expect(create(true)).toBeUndefined()
    expect(create(false)).toBe(true)
  })
})

describe('a run’s terminal', () => {
  it('is a temporary shell with a workflow id, out of the sidebar until opened', () => {
    const store = setup()
    const added = store.createTemporaryShell('w1', 'claude', {
      name: 'Workflow: Nightly review',
      workflow: WORKFLOW.id
    })
    expect(added.ok && added.value).toMatchObject({
      name: 'Workflow: Nightly review',
      temporary: true,
      workflow: WORKFLOW.id
    })
    const id = added.ok ? added.value.id : ''
    expect(id.startsWith('workflow:')).toBe(true)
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

  it('gets BIKUBE_WORKFLOW in its shell, and no other terminal does', () => {
    const env = (cardId: string): Record<string, string> =>
      boardShellEnv({
        cardId,
        socketPath: '/s',
        binDir: '/app/bin',
        executable: '/app/bikube',
        cliPath: '/app/cli.js',
        path: '/usr/bin'
      })
    expect(env('workflow:abc').BIKUBE_WORKFLOW).toBe('1')
    expect(env('abc').BIKUBE_WORKFLOW).toBeUndefined()
    expect(env('workflow:abc').BIKUBE_ORCHESTRATOR).toBeUndefined()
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
        workflowRun: (id) =>
          id === 'c1'
            ? { workflow: WORKFLOW, startedAt: 'today', payload: 'Branch fix-login' }
            : undefined
      }
    )
    const output = reply.ok ? (reply.output ?? '') : ''
    expect(output).toContain('You are running as the workflow "Nightly review"')
    expect(output).toContain('It has a schedule (Every day at 09:00, cron 0 9 * * *)')
    expect(output).toContain('This run started today.')
    expect(output).toContain('## Payload\n\nWhoever started this run')
    expect(output).toContain('\n\nBranch fix-login\n')
    expect(output).toContain('## This run\n\nReview the open pull requests.\n')
    expect(output).toContain("bikube workflow done '<one-line result>'")
    expect(output).toContain('## What Bikube has')
    expect(output).toContain('- board notify [--tone')
    // The Orchestrator's own introduction and the user's orchestrator instructions stay out.
    expect(output).not.toContain('You are the Orchestrator')
    expect(output).not.toContain('Orchestrator only.')
    expect(output).not.toContain('\\')
  })

  it('keeps the whole guide when it has no reference heading', () => {
    const guide = workflowGuide({
      workflow: WORKFLOW,
      workspace: 'Proj',
      folder: '/x',
      orchestratorGuide: 'plain text',
      startedAt: 'today'
    })
    expect(guide.endsWith('plain text')).toBe(true)
    expect(guide).toContain('This run was started with no payload')
    const onDemand = workflowGuide({
      workflow: { ...WORKFLOW, schedule: '' },
      workspace: 'Proj',
      folder: '/x',
      orchestratorGuide: '',
      startedAt: 'today'
    })
    expect(onDemand).toContain('It has no schedule')
    expect(orchestratorGuide('Proj', '/x', '', false)).toContain('board notify')
  })
})

describe('LocalFileStore', () => {
  it('writes the validated value 0600 and reads it back; a bad file reads as empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bikube-local-'))
    const store = new LocalFileStore({ dir, file: 'e.json', validate: validateWorkflowsFile, fs })
    expect(store.read()).toEqual({ version: 1, workspaces: {} })
    expect(store.save({ version: 1, workspaces: { w1: [WORKFLOW, 'junk'] } })).toBe(true)
    expect(store.read()).toEqual({ version: 1, workspaces: { w1: [WORKFLOW] } })
    expect(JSON.parse(readFileSync(join(dir, 'e.json'), 'utf8')).workspaces.w1).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'e.json')).mode & 0o777).toBe(0o600)
    }
    writeFileSync(join(dir, 'e.json'), '{not json')
    expect(store.read()).toEqual({ version: 1, workspaces: {} })
  })
})

describe('board architecture', () => {
  const workspace = {
    id: 'w1',
    name: 'W',
    directory: '/w',
    cards: [],
    shells: []
  } as unknown as Workspace
  const publish = { command: 'architecture', action: 'publish' } as const

  it("is answered only for the architecture diagram's own run", async () => {
    const published: string[] = []
    const answers = {
      systemRun: (workspaceId: string, terminalId: string) =>
        workspaceId === 'w1' && terminalId === 'workflow:run'
          ? ('architecture' as const)
          : undefined,
      architecture: async (_workspace: Workspace, terminalId: string) => {
        published.push(terminalId)
        return { ok: true as const, output: '' }
      }
    }
    // A card's agent, a shell, another workflow's run: refused, nothing reaching main.
    for (const id of ['card-1', 'workflow:other']) {
      expect(await answerWorkflows(workspace, id, publish, answers)).toEqual({
        ok: false,
        error: ARCHITECTURE_RUN_ONLY
      })
    }
    expect(
      await answerWorkflows(workspace, 'workflow:run', publish, {
        architecture: answers.architecture
      })
    ).toEqual({ ok: false, error: ARCHITECTURE_RUN_ONLY })
    expect(published).toEqual([])
    expect(await answerWorkflows(workspace, 'workflow:run', publish, answers)).toEqual({
      ok: true,
      output: ''
    })
    expect(published).toEqual(['workflow:run'])
  })

  it('lets a system run report its end and nothing else of workflows', async () => {
    const finished: string[] = []
    const started: string[] = []
    const answers = {
      systemRun: () => 'architecture' as const,
      workflows: () => [],
      finish: (terminalId: string, outcome: string) => {
        finished.push(`${terminalId} ${outcome}`)
        return true
      },
      run: (_workspaceId: string, id: string) => {
        started.push(id)
        return true
      }
    }
    for (const command of [
      { command: 'workflow', action: 'list', json: false },
      { command: 'workflow', action: 'run', workflow: 'nightly', text: 'x' },
      { command: 'workflow', action: 'delete', workflow: 'nightly' }
    ] as const) {
      expect(
        await answerWorkflows(workspace, 'workflow:run', command as never, answers as never)
      ).toEqual({ ok: false, error: SYSTEM_RUN_NO_WORKFLOWS })
    }
    expect(started).toEqual([])
    expect(
      await answerWorkflows(
        workspace,
        'workflow:run',
        { command: 'workflow', action: 'done', text: '' } as never,
        answers as never
      )
    ).toEqual({ ok: true })
    expect(finished).toEqual(['workflow:run done'])
  })
})
