import { describe, expect, it } from 'vitest'
import type { Card, Workspace, WorkspaceState } from './workspace-store'
import {
  expandHome,
  joinBoards,
  parseSyncFile,
  portableDirectory,
  serializeSyncFile,
  toSyncBoard
} from './sync-file'

const HOME = '/tmp/ha'

function card(id: string, columnId: string, over: Partial<Card> = {}): Card {
  return {
    id,
    columnId,
    title: `Card ${id}`,
    directory: `${HOME}/proj`,
    startup: { kind: 'claude' },
    agentSessionId: `session-${id}`,
    claudeStarted: true,
    startedAgents: [],
    ...over
  }
}

function workspace(id: string, name: string, over: Partial<Workspace> = {}): Workspace {
  return {
    id,
    name,
    directory: `${HOME}/proj`,
    columns: [
      { id: `${id}-backlog`, name: 'Backlog' },
      { id: `${id}-running`, name: 'Running' }
    ],
    cards: [],
    nextCardNumber: 2,
    defaultStartup: { kind: 'claude' },
    shells: [],
    worktreeSetup: '',
    ...over
  }
}

describe('home mapping (#13 D5, AC5)', () => {
  it.each([
    ['/tmp/ha', '~'],
    ['/tmp/ha/', '~'],
    ['/tmp/ha/proj', '~/proj'],
    ['/tmp/ha/a/b', '~/a/b'],
    ['/tmp/hab/proj', '/tmp/hab/proj'],
    ['/srv/proj', '/srv/proj']
  ])('writes local %s as %s for home /tmp/ha', (dir, written) => {
    expect(portableDirectory(dir, '/tmp/ha')).toBe(written)
    expect(portableDirectory(dir, '/tmp/ha/')).toBe(written)
  })

  it.each([
    ['~', '/tmp/hb'],
    ['~/proj', '/tmp/hb/proj'],
    ['~/a/b', '/tmp/hb/a/b'],
    ['/srv/proj', '/srv/proj'],
    ['~other/proj', '~other/proj']
  ])('reads local %s as %s for home /tmp/hb', (dir, read) => {
    expect(expandHome(dir, '/tmp/hb')).toBe(read)
    expect(expandHome(dir, '/tmp/hb/')).toBe(read)
  })
})

describe('the board written to the sync file (#13 D2, D3, D5, D6, AC1, AC5)', () => {
  const api = workspace('api', 'api', {
    cards: [card('c1', 'api-backlog', { title: 'Terminal 1' })]
  })
  const srv = workspace('srv', 'srv', {
    directory: '~/srv',
    host: 'devbox',
    cards: [card('c2', 'srv-running', { directory: '~/srv', host: 'devbox' })]
  })
  const state: WorkspaceState = { workspaces: [api, srv], activeId: 'srv' }

  it('holds every workspace without the active one, local directories mapped to ~', () => {
    const board = toSyncBoard(state, HOME)
    expect(board).not.toHaveProperty('activeId')
    expect(board.workspaces.map((w) => w.name)).toEqual(['api', 'srv'])
    expect(board.workspaces[0]).toEqual({
      ...api,
      directory: '~/proj',
      cards: [{ ...api.cards[0], directory: '~/proj', claudeStarted: false }]
    })
  })

  it('writes local cards with claudeStarted false and SSH ones as they are, directories unchanged', () => {
    const [, written] = toSyncBoard(state, HOME).workspaces
    expect(written).toEqual(srv)
    expect(written.cards[0].claudeStarted).toBe(true)
  })

  it("writes local cards' startedAgents empty and SSH ones' as they are (#21 D7)", () => {
    const started = toSyncBoard(
      {
        workspaces: [
          workspace('api', 'api', {
            cards: [
              card('l', 'api-backlog', { startup: { kind: 'codex' }, startedAgents: ['codex'] }),
              card('r', 'api-backlog', {
                host: 'devbox',
                startup: { kind: 'codex' },
                startedAgents: ['codex', 'gemini']
              })
            ]
          })
        ],
        activeId: 'api'
      },
      HOME
    ).workspaces[0].cards.map((c) => [c.id, c.startedAgents])
    expect(started).toEqual([
      ['l', []],
      ['r', ['codex', 'gemini']]
    ])
  })

  it('serializes version 1, savedAt in UTC and the board, and nothing else', () => {
    const board = toSyncBoard(state, HOME)
    const text = serializeSyncFile(board, new Date(Date.UTC(2026, 9, 14, 9, 5, 0)))
    expect(JSON.parse(text)).toEqual({
      version: 1,
      savedAt: '2026-10-14T09:05:00.000Z',
      board: JSON.parse(JSON.stringify(board))
    })
  })

  it('writes the same text for the same board whatever the key order in memory', () => {
    const reordered: Workspace = {
      worktreeSetup: api.worktreeSetup,
      shells: api.shells,
      defaultStartup: api.defaultStartup,
      nextCardNumber: api.nextCardNumber,
      cards: api.cards.map((c) => ({
        startedAgents: c.startedAgents,
        claudeStarted: c.claudeStarted,
        agentSessionId: c.agentSessionId,
        startup: c.startup,
        directory: c.directory,
        title: c.title,
        columnId: c.columnId,
        id: c.id
      })),
      columns: api.columns,
      directory: api.directory,
      name: api.name,
      id: api.id
    }
    const at = new Date(0)
    expect(
      serializeSyncFile(toSyncBoard({ workspaces: [reordered], activeId: 'api' }, HOME), at)
    ).toBe(serializeSyncFile(toSyncBoard({ workspaces: [api], activeId: 'api' }, HOME), at))
  })
})

describe('reading the sync file (#13 D3, D5, D6)', () => {
  const api = workspace('api', 'api', {
    cards: [card('c1', 'api-backlog', { title: 'Terminal 1' })]
  })
  const srv = workspace('srv', 'srv', {
    directory: '~/srv',
    host: 'devbox',
    cards: [card('c2', 'srv-running', { directory: '~/srv', host: 'devbox' })]
  })
  const written = serializeSyncFile(
    toSyncBoard({ workspaces: [api, srv], activeId: 'api' }, HOME),
    new Date(0)
  )
  const fileWith = (change: (file: Record<string, unknown>) => void): string => {
    const file = JSON.parse(written) as Record<string, unknown>
    change(file)
    return JSON.stringify(file)
  }

  it("expands local directories under this machine's home and keeps SSH ones", () => {
    const parsed = parseSyncFile(written, '/tmp/hb')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const [readApi, readSrv] = parsed.workspaces
    expect(readApi.directory).toBe('/tmp/hb/proj')
    expect(readApi.cards[0]).toEqual({
      ...api.cards[0],
      directory: '/tmp/hb/proj',
      claudeStarted: false
    })
    expect(readSrv).toEqual(srv)
  })

  it('reads a local card the file marks as started as not started (D6)', () => {
    const text = fileWith((f) => {
      const board = f.board as { workspaces: { cards: { claudeStarted: boolean }[] }[] }
      board.workspaces[0].cards[0].claudeStarted = true
    })
    const parsed = parseSyncFile(text, HOME)
    expect(parsed.ok && parsed.workspaces[0].cards[0].claudeStarted).toBe(false)
  })

  it("reads a local card's startedAgents as empty and an SSH card's as written (#21 D7)", () => {
    const text = fileWith((f) => {
      const board = f.board as { workspaces: { cards: { startedAgents: string[] }[] }[] }
      board.workspaces[0].cards[0].startedAgents = ['codex']
      board.workspaces[1].cards[0].startedAgents = ['opencode']
    })
    const parsed = parseSyncFile(text, HOME)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.workspaces.map((w) => w.cards[0].startedAgents)).toEqual([[], ['opencode']])
  })

  it("reads a Pi card and an SSH card's started Pi (#65 AC8)", () => {
    const text = fileWith((f) => {
      const board = f.board as {
        workspaces: { cards: { startup: unknown; startedAgents: string[] }[] }[]
      }
      board.workspaces[0].cards[0].startup = { kind: 'pi' }
      board.workspaces[1].cards[0].startup = { kind: 'pi' }
      board.workspaces[1].cards[0].startedAgents = ['pi']
    })
    const parsed = parseSyncFile(text, HOME)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.workspaces.map((w) => w.cards[0].startup)).toEqual([
      { kind: 'pi' },
      { kind: 'pi' }
    ])
    expect(parsed.workspaces.map((w) => w.cards[0].startedAgents)).toEqual([[], ['pi']])
  })

  it('reads a file without startedAgents as empty (#21 D7)', () => {
    const text = fileWith((f) => {
      const board = f.board as { workspaces: { cards: Record<string, unknown>[] }[] }
      for (const w of board.workspaces) for (const c of w.cards) delete c.startedAgents
    })
    const parsed = parseSyncFile(text, HOME)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.workspaces.map((w) => w.cards[0].startedAgents)).toEqual([[], []])
  })

  it('reads an empty board', () => {
    const parsed = parseSyncFile(
      '{"version":1,"savedAt":"2026-10-14T09:05:00.000Z","board":{"workspaces":[]}}',
      HOME
    )
    expect(parsed).toEqual({ ok: true, workspaces: [] })
  })

  it.each<[string, string]>([
    ['not JSON', 'not json'],
    ['an array', '[]'],
    ['another version', fileWith((f) => (f.version = 2))],
    ['no savedAt', fileWith((f) => delete f.savedAt)],
    ['a savedAt that is no date', fileWith((f) => (f.savedAt = 'yesterday'))],
    ['no board', fileWith((f) => delete f.board)],
    ['a board without workspaces', fileWith((f) => (f.board = {}))],
    [
      'a duplicate id',
      fileWith((f) => {
        const board = f.board as { workspaces: { id: string }[] }
        board.workspaces[1].id = board.workspaces[0].id
      })
    ],
    [
      'a card with startup kind pie',
      fileWith((f) => {
        const board = f.board as { workspaces: { cards: { startup: unknown }[] }[] }
        board.workspaces[0].cards[0].startup = { kind: 'pie' }
      })
    ],
    [
      'a card in an unknown column',
      fileWith((f) => {
        const board = f.board as { workspaces: { cards: { columnId: string }[] }[] }
        board.workspaces[0].cards[0].columnId = 'nope'
      })
    ]
  ])('rejects a file with %s as unreadable', (_, text) => {
    expect(parseSyncFile(text, HOME).ok).toBe(false)
  })
})

describe('joining the boards when sync is turned on (#13 D9, AC3)', () => {
  it("takes the file's workspaces in order, then this machine's the file lacks, in order", () => {
    const fileApi = workspace('api', 'api')
    const fileDocs = workspace('docs', 'docs')
    const localWeb = workspace('web', 'web')
    const localOps = workspace('ops', 'ops')
    expect(joinBoards([fileApi, fileDocs], [localWeb, localOps]).map((w) => w.id)).toEqual([
      'api',
      'docs',
      'web',
      'ops'
    ])
  })

  it('takes a workspace both have from the file', () => {
    const fileApi = workspace('api', 'api renamed')
    const localApi = workspace('api', 'api', { cards: [card('c1', 'api-backlog')] })
    const localWeb = workspace('web', 'web')
    expect(joinBoards([fileApi], [localWeb, localApi])).toEqual([fileApi, localWeb])
  })

  it("is this machine's board when the file's is empty", () => {
    const localWeb = workspace('web', 'web')
    expect(joinBoards([], [localWeb])).toEqual([localWeb])
  })
})

describe('worktree cards in the sync file', () => {
  it('writes the worktree with home as ~ and reads it back expanded', () => {
    const worktree = { path: `${HOME}/wt/fix`, branch: 'bikube/fix', repo: `${HOME}/proj` }
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [card('k', 'w-backlog', { directory: `${HOME}/wt/fix`, worktree })]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]!.worktree).toEqual({
      path: '~/wt/fix',
      branch: 'bikube/fix',
      repo: '~/proj'
    })
    const read = parseSyncFile(serializeSyncFile(board, new Date(0)), HOME)
    expect(read.ok && read.workspaces[0]!.cards[0]!.worktree).toEqual(worktree)
  })
})

describe('worktree setup in the sync file (#39 D1, AC12)', () => {
  it('writes the workspace setup and reads it back on the other machine', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [workspace('w', 'alpha', { worktreeSetup: 'npm ci' })]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.worktreeSetup).toBe('npm ci')
    const read = parseSyncFile(serializeSyncFile(board, new Date(0)), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.worktreeSetup).toBe('npm ci')
  })
})

describe('shells in the sync file', () => {
  it('writes a shell’s type and reads it back on the other machine', () => {
    const shell = {
      id: 's1',
      name: 'Dev',
      command: 'npm run dev',
      autostart: true,
      type: 'trigger' as const
    }
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [workspace('w', 'alpha', { shells: [shell] })]
    }
    const read = parseSyncFile(serializeSyncFile(toSyncBoard(state, HOME), new Date(0)), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.shells).toEqual([shell])
  })
})

describe("cards and shells claiming an Orchestrator's id in the sync file (#81 D16)", () => {
  it('drops them, reading the rest', () => {
    const shell = { id: 's1', name: 'Dev', command: '', autostart: false, type: 'shell' as const }
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [card('k', 'w-backlog'), card('orchestrator:w', 'w-backlog')],
          shells: [shell, { ...shell, id: 'orchestrator:s' }]
        })
      ]
    }
    const read = parseSyncFile(serializeSyncFile(toSyncBoard(state, HOME), new Date(0)), HOME)
    expect(read.ok && read.workspaces[0]!.cards.map((c) => c.id)).toEqual(['k'])
    expect(read.ok && read.workspaces[0]!.shells).toEqual([shell])
  })
})

describe("a card's pending setup is not synced (#39 D8, AC12)", () => {
  it('writes no setup on any card, and reads a card the file gives one as having none', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          worktreeSetup: 'npm ci',
          cards: [card('k', 'w-backlog', { setup: 'npm ci' })]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]).not.toHaveProperty('setup')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    file.board.workspaces[0].cards[0].setup = 'npm ci'
    const read = parseSyncFile(JSON.stringify(file), HOME)
    expect(read.ok && read.workspaces[0]!.cards[0]).not.toHaveProperty('setup')
  })
})

describe('workspace logos in the sync file (#59 D6, AC6)', () => {
  it('writes the logo, absent for none, and reads it back on the other machine', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [workspace('w', 'alpha', { logo: 'rocket' }), workspace('v', 'beta')]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.logo).toBe('rocket')
    expect(board.workspaces[1]!).not.toHaveProperty('logo')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    expect(file.board.workspaces[0].logo).toBe('rocket')
    expect(file.board.workspaces[1]).not.toHaveProperty('logo')
    const read = parseSyncFile(serializeSyncFile(board, new Date(0)), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.logo).toBe('rocket')
    expect(read.ok && read.workspaces[1]!).not.toHaveProperty('logo')
  })
})

describe('workspace views and card times in the sync file', () => {
  it('writes the view and when a card was created, never when it was opened here', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          view: 'grid',
          cards: [
            card('a', 'w-backlog', { createdAt: 42, lastOpenedAt: 99 }),
            card('b', 'w-backlog')
          ]
        }),
        workspace('v', 'beta')
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.view).toBe('grid')
    expect(board.workspaces[1]!).not.toHaveProperty('view')
    expect(board.workspaces[0]!.cards[0]!.createdAt).toBe(42)
    expect(board.workspaces[0]!.cards[0]!).not.toHaveProperty('lastOpenedAt')
    expect(board.workspaces[0]!.cards[1]!).not.toHaveProperty('createdAt')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    // A file that holds one anyway (another version) gives none.
    file.board.workspaces[0].cards[0].lastOpenedAt = 7
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.view).toBe('grid')
    expect(read.ok && read.workspaces[1]!).not.toHaveProperty('view')
    expect(read.ok && read.workspaces[0]!.cards[0]!.createdAt).toBe(42)
    expect(read.ok && read.workspaces[0]!.cards[0]!).not.toHaveProperty('lastOpenedAt')
  })

  it('writes and reads a recent sort like the view (#69 D12)', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [workspace('w', 'alpha', { sort: 'recent' }), workspace('v', 'beta')]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.sort).toBe('recent')
    expect(board.workspaces[1]!).not.toHaveProperty('sort')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    file.board.workspaces[1].sort = 'sideways'
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.sort).toBe('recent')
    expect(read.ok && read.workspaces[1]!).not.toHaveProperty('sort')
  })

  it('writes and reads a message board turned on like the view (#85 D19, AC22)', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [workspace('w', 'alpha', { messageBoard: true }), workspace('v', 'beta')]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.messageBoard).toBe(true)
    expect(board.workspaces[1]!).not.toHaveProperty('messageBoard')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    file.board.workspaces[1].messageBoard = 'yes'
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.messageBoard).toBe(true)
    expect(read.ok && read.workspaces[1]!).not.toHaveProperty('messageBoard')
  })

  it("never writes or reads a card's last status and usage", () => {
    const usage = {
      input: 1,
      output: 2,
      cacheWrite: 3,
      cacheRead: 4,
      tokens: 10,
      context: 7,
      model: 'claude-opus-5-5'
    }
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [card('a', 'w-backlog', { lastStatus: 'Tests green', lastUsage: usage })]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]!).not.toHaveProperty('lastStatus')
    expect(board.workspaces[0]!.cards[0]!).not.toHaveProperty('lastUsage')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    file.board.workspaces[0].cards[0].lastStatus = 'from elsewhere'
    file.board.workspaces[0].cards[0].lastUsage = usage
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.cards[0]!).not.toHaveProperty('lastStatus')
    expect(read.ok && read.workspaces[0]!.cards[0]!).not.toHaveProperty('lastUsage')
  })
})

describe('automatic move rules in the sync file (#42 D7, AC11)', () => {
  it('writes autoMove, absent with every rule off, and reads it back on the other machine', () => {
    const rules = { waiting: 'w-running', stopped: 'w-backlog' }
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [workspace('w', 'alpha', { autoMove: rules }), workspace('v', 'beta')]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.autoMove).toEqual(rules)
    expect(board.workspaces[0]!.autoMove).not.toBe(rules)
    expect(board.workspaces[1]!).not.toHaveProperty('autoMove')
    const text = serializeSyncFile(board, new Date(0))
    expect(JSON.parse(text).board.workspaces[1]).not.toHaveProperty('autoMove')
    const read = parseSyncFile(text, '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.autoMove).toEqual(rules)
    expect(read.ok && read.workspaces[1]!).not.toHaveProperty('autoMove')
  })

  it('reads a rule naming an unknown column as off, and rejects a bad autoMove', () => {
    const fileWith = (autoMove: unknown): string =>
      JSON.stringify({
        version: 1,
        savedAt: new Date(0).toISOString(),
        board: { workspaces: [{ ...workspace('w', 'alpha'), autoMove }] }
      })
    const read = parseSyncFile(fileWith({ working: 'gone', waiting: 'w-running' }), HOME)
    expect(read.ok && read.workspaces[0]!.autoMove).toEqual({ waiting: 'w-running' })
    const gone = parseSyncFile(fileWith({ stopped: 'gone' }), HOME)
    expect(gone.ok && gone.workspaces[0]!).not.toHaveProperty('autoMove')
    expect(parseSyncFile(fileWith(5), HOME).ok).toBe(false)
    expect(parseSyncFile(fileWith({ waiting: 5 }), HOME).ok).toBe(false)
  })
})

describe('temporary shells never reach the sync file (#66 D2, AC4)', () => {
  it('leaves them out of the board it writes', () => {
    const named = { id: 's1', name: 'Dev', command: '', autostart: false, type: 'shell' as const }
    const temp = { ...named, id: 's2', name: 'Terminal 1', temporary: true as const }
    const board = toSyncBoard(
      { workspaces: [workspace('w', 'alpha', { shells: [named, temp] })], activeId: 'w' },
      HOME
    )
    expect(board.workspaces[0]!.shells).toEqual([named])
  })
})

describe('card descriptions in the sync file (#69 D1)', () => {
  it('writes a description only on a card with one, reads it back, and drops a bad one', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [card('a', 'w-backlog', { description: '# Port\nDo X' }), card('b', 'w-backlog')]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]!.description).toBe('# Port\nDo X')
    expect(board.workspaces[0]!.cards[1]!).not.toHaveProperty('description')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.cards[0]!.description).toBe('# Port\nDo X')
    expect(read.ok && read.workspaces[0]!.cards[1]!).not.toHaveProperty('description')
    file.board.workspaces[0].cards[0].description = ['not', 'text']
    const bad = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(bad.ok && bad.workspaces[0]!.cards.map((c) => c.id)).toEqual(['a', 'b'])
    expect(bad.ok && bad.workspaces[0]!.cards[0]!).not.toHaveProperty('description')
  })
})

describe('the New mark in the sync file (#69 D11)', () => {
  it('writes unopened only on a card marked, reads it back, and drops a bad value', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [card('a', 'w-backlog', { unopened: true }), card('b', 'w-backlog')]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]!.unopened).toBe(true)
    expect(board.workspaces[0]!.cards[1]!).not.toHaveProperty('unopened')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.cards[0]!.unopened).toBe(true)
    expect(read.ok && read.workspaces[0]!.cards[1]!).not.toHaveProperty('unopened')
    file.board.workspaces[0].cards[0].unopened = 1
    const bad = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(bad.ok && bad.workspaces[0]!.cards.map((c) => c.id)).toEqual(['a', 'b'])
    expect(bad.ok && bad.workspaces[0]!.cards[0]!).not.toHaveProperty('unopened')
  })
})

describe('a pending worktree in the sync file (#69 D10)', () => {
  it('writes it only on a card that has one, reads it back, and drops a bad value', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [
            card('a', 'w-backlog', { pendingWorktree: { branch: 'port-x' } }),
            card('b', 'w-backlog')
          ]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]!.pendingWorktree).toEqual({ branch: 'port-x' })
    expect(board.workspaces[0]!.cards[1]!).not.toHaveProperty('pendingWorktree')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.cards[0]!.pendingWorktree).toEqual({ branch: 'port-x' })
    expect(read.ok && read.workspaces[0]!.cards[1]!).not.toHaveProperty('pendingWorktree')
    file.board.workspaces[0].cards[0].pendingWorktree = { branch: 7 }
    const bad = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(bad.ok && bad.workspaces[0]!.cards.map((c) => c.id)).toEqual(['a', 'b'])
    expect(bad.ok && bad.workspaces[0]!.cards[0]!).not.toHaveProperty('pendingWorktree')
  })
})

describe("the Orchestrator's conversation in the sync file (#81 D8, AC15)", () => {
  it('writes its session id, with nothing started (as a local card), and reads it back', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          orchestrator: {
            agentSessionId: 'session-o',
            claudeStarted: true,
            startedAgents: ['codex']
          }
        }),
        workspace('v', 'beta')
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.orchestrator).toEqual({
      agentSessionId: 'session-o',
      claudeStarted: false,
      startedAgents: []
    })
    expect(board.workspaces[1]!).not.toHaveProperty('orchestrator')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.orchestrator).toEqual({
      agentSessionId: 'session-o',
      claudeStarted: false,
      startedAgents: []
    })
    file.board.workspaces[0].orchestrator = { agentSessionId: 7 }
    const bad = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(bad.ok && bad.workspaces[0]!).not.toHaveProperty('orchestrator')
  })
})

describe('orchestrated cards in the sync file (#81 D18)', () => {
  it('writes orchestrated only on a card marked, reads it back, and drops a bad value', () => {
    const state: WorkspaceState = {
      activeId: 'w',
      workspaces: [
        workspace('w', 'alpha', {
          cards: [card('a', 'w-backlog', { orchestrated: true }), card('b', 'w-backlog')]
        })
      ]
    }
    const board = toSyncBoard(state, HOME)
    expect(board.workspaces[0]!.cards[0]!.orchestrated).toBe(true)
    expect(board.workspaces[0]!.cards[1]!).not.toHaveProperty('orchestrated')
    const file = JSON.parse(serializeSyncFile(board, new Date(0)))
    const read = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(read.ok && read.workspaces[0]!.cards[0]!.orchestrated).toBe(true)
    expect(read.ok && read.workspaces[0]!.cards[1]!).not.toHaveProperty('orchestrated')
    file.board.workspaces[0].cards[0].orchestrated = 1
    const bad = parseSyncFile(JSON.stringify(file), '/tmp/hb')
    expect(bad.ok && bad.workspaces[0]!.cards.map((c) => c.id)).toEqual(['a', 'b'])
    expect(bad.ok && bad.workspaces[0]!.cards[0]!).not.toHaveProperty('orchestrated')
  })
})
