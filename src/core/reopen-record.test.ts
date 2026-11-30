import { describe, expect, it } from 'vitest'
import { openTab, NO_TABS } from './editor-tabs'
import { initialLayout, splitFocused, toggleZoom, type PaneLayout } from './split-tree'
import {
  NO_VIEWS,
  rememberAgentSetup,
  rememberCard,
  rememberFiles,
  rememberMessages
} from './view-memory'
import {
  buildReopenRecord,
  planReopen,
  reopenCounts,
  type ReopenBoard,
  validateReopenRecord,
  type ReopenBuildInput,
  type ReopenRecord
} from './reopen-record'

const layout = {
  tree: {
    kind: 'split',
    direction: 'right',
    ratio: 0.3,
    first: { kind: 'leaf', id: 'main' },
    second: {
      kind: 'split',
      direction: 'down',
      first: { kind: 'leaf', id: 'p1' },
      second: { kind: 'leaf', id: 'p2' }
    }
  },
  focused: 'p1',
  zoomed: true,
  panes: { p1: {}, p2: { directory: '/tmp' } }
}

const good: ReopenRecord = {
  version: 1,
  savedAt: 1000,
  workspaces: {
    w1: {
      running: [
        {
          id: 'c1',
          kind: 'card',
          layout: layout as ReopenRecord['workspaces'][string]['running'][number]['layout']
        },
        { id: 's1', kind: 'shell' },
        { id: 'orchestrator:w1', kind: 'orchestrator' },
        { id: 't1', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' }
      ],
      view: { kind: 'card', cardId: 'c1' },
      agentSetupOpen: true,
      tabs: {
        active: '/w/README.md',
        items: [
          { ref: { kind: 'folder', folder: '/w', path: 'a.ts' } },
          { ref: { kind: 'folder', folder: '/w', path: 'README.md' }, markdown: 'preview' },
          { ref: { kind: 'listed', folder: '/w', path: '/home/u/.claude/CLAUDE.md' } }
        ]
      }
    }
  }
}

describe('validateReopenRecord (#84 D5)', () => {
  it('keeps a well-formed record as it is', () => {
    expect(validateReopenRecord(JSON.parse(JSON.stringify(good)))).toEqual(good)
  })

  it('reads a bad file as no record', () => {
    for (const bad of [null, 'x', [], {}, { ...good, version: 2 }, { ...good, savedAt: 'now' }])
      expect(validateReopenRecord(bad)).toBeNull()
    expect(validateReopenRecord({ ...good, workspaces: [] })).toBeNull()
  })

  it('drops malformed entries one by one, keeping the rest', () => {
    const record = JSON.parse(JSON.stringify(good))
    const w = record.workspaces.w1
    w.running.push(
      { id: '', kind: 'card' },
      { id: 'x', kind: 'window' },
      { id: 'c9', kind: 'card', name: 'Terminal 9' },
      { id: 't9', kind: 'temporary' }
    )
    w.tabs.items.push({ ref: { kind: 'folder', folder: 'relative', path: 'a' } }, { ref: null })
    w.tabs.items[0].markdown = 'split'
    record.workspaces.w2 = { running: 'no' }
    record.workspaces.w3 = { running: [], view: { kind: 'card' }, agentSetupOpen: 'yes' }
    const read = validateReopenRecord(record)!
    expect(read.workspaces.w1.running.map((r) => r.id)).toEqual([
      'c1',
      's1',
      'orchestrator:w1',
      't1',
      'c9'
    ])
    // A name or directory only for a temporary shell.
    expect(read.workspaces.w1.running[4]).toEqual({ id: 'c9', kind: 'card' })
    expect(read.workspaces.w1.tabs!.items).toHaveLength(3)
    expect(read.workspaces.w1.tabs!.items[0]).toEqual({
      ref: { kind: 'folder', folder: '/w', path: 'a.ts' }
    })
    expect(read.workspaces).not.toHaveProperty('w2')
    expect(read.workspaces.w3).toEqual({ running: [] })
  })

  it('drops a layout that is not a valid pane tree, keeping its entry', () => {
    const bad = (change: Record<string, unknown>): unknown => {
      const record = JSON.parse(JSON.stringify(good))
      Object.assign(record.workspaces.w1.running[0].layout, change)
      return validateReopenRecord(record)!.workspaces.w1.running[0]
    }
    expect(bad({ focused: 'nope' })).toEqual({ id: 'c1', kind: 'card' })
    expect(bad({ tree: { kind: 'leaf', id: 'p1' } })).toEqual({ id: 'c1', kind: 'card' })
    expect(
      bad({
        tree: {
          kind: 'split',
          direction: 'right',
          first: { kind: 'leaf', id: 'main' },
          second: { kind: 'leaf', id: 'main' }
        }
      })
    ).toEqual({ id: 'c1', kind: 'card' })
    expect(bad({ zoomed: false })).toEqual({ id: 'c1', kind: 'card' })
    expect(bad({ panes: { p3: {} } })).toEqual({ id: 'c1', kind: 'card' })
    const ratio = JSON.parse(JSON.stringify(good))
    ratio.workspaces.w1.running[0].layout.tree.ratio = 2
    expect(validateReopenRecord(ratio)!.workspaces.w1.running[0].layout).toBeUndefined()
  })

  it('drops a pane directory that is not absolute', () => {
    const record = JSON.parse(JSON.stringify(good))
    record.workspaces.w1.running[0].layout.panes.p2.directory = 'tmp'
    expect(validateReopenRecord(record)!.workspaces.w1.running[0].layout!.panes).toEqual({
      p1: {},
      p2: {}
    })
  })
})

describe('buildReopenRecord (#84 D1, D5)', () => {
  const workspaces: ReopenBuildInput['workspaces'] = [
    {
      id: 'w1',
      cards: [{ id: 'a' }, { id: 'b' }],
      shells: [
        { id: 'dev', name: 'Dev' },
        { id: 'idle', name: 'Idle' },
        { id: 't2', name: 'Terminal 2', temporary: true }
      ]
    },
    { id: 'w2', cards: [{ id: 'c' }], shells: [] },
    { id: 'w3', cards: [], shells: [] }
  ]
  const running = new Set(['a', 'dev', 't2', 'orchestrator:w1', 'c'])
  const base: ReopenBuildInput = {
    now: 42,
    workspaces,
    isRunning: (id) => running.has(id),
    layout: () => undefined,
    directory: () => undefined,
    views: NO_VIEWS,
    openSetups: [],
    tabs: NO_TABS,
    markdownMode: () => null
  }

  it('lists each running card, named shell, Orchestrator and temporary shell, nothing stopped', () => {
    const record = buildReopenRecord({
      ...base,
      directory: (id, pane) => (id === 't2' && pane === 'main' ? '/tmp' : undefined)
    })
    expect(record).toEqual({
      version: 1,
      savedAt: 42,
      workspaces: {
        w1: {
          running: [
            { id: 'orchestrator:w1', kind: 'orchestrator' },
            { id: 'a', kind: 'card' },
            { id: 'dev', kind: 'shell' },
            { id: 't2', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' }
          ]
        },
        w2: { running: [{ id: 'c', kind: 'card' }] }
      }
    })
    // The record round-trips through validation unchanged.
    expect(validateReopenRecord(JSON.parse(JSON.stringify(record)))).toEqual(record)
  })

  it("keeps a split layout with each extra pane's directory, none for a single pane", () => {
    let layout: PaneLayout = splitFocused(initialLayout(), 'right', 'p1')
    layout = splitFocused(layout, 'down', 'p2')
    layout = toggleZoom({ ...layout, focused: 'p1' })
    const record = buildReopenRecord({
      ...base,
      layout: (id) => (id === 'a' ? layout : id === 'dev' ? initialLayout() : undefined),
      directory: (id, pane) => (id === 'a' && pane === 'p2' ? '/tmp' : undefined)
    })
    const [, a, dev] = record.workspaces.w1.running
    expect(a.layout).toEqual({
      tree: layout.tree,
      focused: 'p1',
      zoomed: true,
      panes: { p1: {}, p2: { directory: '/tmp' } }
    })
    expect(dev).toEqual({ id: 'dev', kind: 'shell' })
    expect(validateReopenRecord(JSON.parse(JSON.stringify(record)))).toEqual(record)
  })

  it("keeps each workspace's view, open Agent setup and editor tabs", () => {
    let tabs = openTab(NO_TABS, 'w3', {
      id: '/w/a.ts',
      ref: { kind: 'folder', folder: '/w', path: 'a.ts' }
    })
    tabs = openTab(tabs, 'w3', {
      id: '/w/README.md',
      ref: { kind: 'folder', folder: '/w', path: 'README.md' }
    })
    const views = rememberFiles(rememberAgentSetup(rememberCard(NO_VIEWS, 'w1', 'a'), 'w2'), 'w3')
    const record = buildReopenRecord({
      ...base,
      views,
      openSetups: ['w2', 'gone'],
      tabs,
      markdownMode: (w, id) => (w === 'w3' && id === '/w/README.md' ? 'preview' : null)
    })
    expect(record.workspaces.w1.view).toEqual({ kind: 'card', cardId: 'a' })
    expect(record.workspaces.w2).toMatchObject({
      view: { kind: 'agentSetup' },
      agentSetupOpen: true
    })
    expect(record.workspaces.w3).toEqual({
      running: [],
      view: { kind: 'files' },
      tabs: {
        active: '/w/README.md',
        items: [
          { ref: { kind: 'folder', folder: '/w', path: 'a.ts' } },
          { ref: { kind: 'folder', folder: '/w', path: 'README.md' }, markdown: 'preview' }
        ]
      }
    })
    expect(record.workspaces).not.toHaveProperty('gone')
  })

  it("keeps a workspace's Message board view and its open sidebar row (#85 D17)", () => {
    const record = buildReopenRecord({
      ...base,
      views: rememberMessages(rememberCard(NO_VIEWS, 'w1', 'a'), 'w3'),
      openBoards: ['w1', 'w3', 'gone']
    })
    expect(record.workspaces.w1).toMatchObject({
      view: { kind: 'card', cardId: 'a' },
      messagesOpen: true
    })
    expect(record.workspaces.w3).toEqual({
      running: [],
      view: { kind: 'messages' },
      messagesOpen: true
    })
    expect(record.workspaces).not.toHaveProperty('gone')
    // The record round-trips through validation unchanged.
    expect(validateReopenRecord(JSON.parse(JSON.stringify(record)))).toEqual(record)
  })

  it('keeps a pending terminal as running, with the layout and folder the launch gave it (D6)', () => {
    const pending = new Map([
      ['b', { id: 'b', kind: 'card' as const, layout: layout as never }],
      ['idle', { id: 'idle', kind: 'shell' as const }],
      ['t2', { id: 't2', kind: 'temporary' as const, name: 'Terminal 2', directory: '/tmp' }]
    ])
    const record = buildReopenRecord({
      ...base,
      isRunning: (id) => id === 'a',
      pending: (id) => pending.get(id)
    })
    expect(record.workspaces.w1.running).toEqual([
      { id: 'a', kind: 'card' },
      { id: 'b', kind: 'card', layout },
      { id: 'idle', kind: 'shell' },
      { id: 't2', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' }
    ])
  })
  it('writes a pending temporary shell under its live name, which may differ (D1.3)', () => {
    const record = buildReopenRecord({
      ...base,
      workspaces: [
        { id: 'w1', cards: [], shells: [{ id: 't9', name: 'Terminal 3', temporary: true }] }
      ],
      isRunning: () => false,
      pending: (id) =>
        id === 't9'
          ? { id: 't9', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' }
          : undefined
    })
    expect(record.workspaces.w1.running).toEqual([
      { id: 't9', kind: 'temporary', name: 'Terminal 3', directory: '/tmp' }
    ])
  })

  it('keeps the folder a terminal and its panes started in while none was reported (D6)', () => {
    const layout = splitFocused(initialLayout(), 'right', 'p1')
    const record = buildReopenRecord({
      ...base,
      workspaces: [
        {
          id: 'w1',
          cards: [],
          shells: [{ id: 't2', name: 'Terminal 2', temporary: true, directory: '/srv/x' }]
        }
      ],
      isRunning: (id) => id === 't2',
      layout: () => layout,
      startedIn: (id, pane) => (id === 't2' && pane === 'p1' ? '/srv/y' : undefined)
    })
    expect(record.workspaces.w1.running).toEqual([
      {
        id: 't2',
        kind: 'temporary',
        name: 'Terminal 2',
        directory: '/srv/x',
        layout: { tree: layout.tree, focused: 'p1', panes: { p1: { directory: '/srv/y' } } }
      }
    ])
    // A reported folder wins over the one it started in.
    const reported = buildReopenRecord({
      ...base,
      workspaces: [
        {
          id: 'w1',
          cards: [],
          shells: [{ id: 't2', name: 'Terminal 2', temporary: true, directory: '/srv/x' }]
        }
      ],
      isRunning: (id) => id === 't2',
      layout: () => layout,
      directory: () => '/tmp',
      startedIn: () => '/srv/y'
    })
    expect(reported.workspaces.w1.running[0]).toMatchObject({
      directory: '/tmp',
      layout: { panes: { p1: { directory: '/tmp' } } }
    })
  })
})

describe('planReopen (#84 D2, D3, D9)', () => {
  const record: ReopenRecord = {
    version: 1,
    savedAt: 1,
    workspaces: {
      p: {
        running: [
          { id: 'a', kind: 'card' },
          { id: 'b', kind: 'card' },
          { id: 'dev', kind: 'shell' },
          { id: 'orchestrator:p', kind: 'orchestrator' },
          { id: 'old-t', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' }
        ],
        view: { kind: 'card', cardId: 'a' },
        tabs: { items: [{ ref: { kind: 'folder', folder: '/p', path: 'a.ts' } }] }
      },
      q: {
        running: [{ id: 'c', kind: 'card' }],
        view: { kind: 'agentSetup' },
        agentSetupOpen: true
      },
      gone: { running: [{ id: 'x', kind: 'card' }], agentSetupOpen: true },
      r: { running: [], view: { kind: 'card', cardId: 'stopped' } }
    }
  }
  const board: ReopenBoard = {
    activeWorkspaceId: 'q',
    workspaces: [
      { id: 'p', cards: [{ id: 'a' }], shells: [{ id: 'dev' }] },
      { id: 'r', cards: [{ id: 'stopped' }], shells: [] },
      { id: 'q', cards: [{ id: 'c' }], shells: [] }
    ]
  }

  it('lists the active workspace first, then sidebar order, skipping what is gone', () => {
    const plan = planReopen(record, board)
    expect(plan.terminals.map((s) => [s.workspaceId, s.entry.id])).toEqual([
      ['q', 'c'],
      ['p', 'a'],
      ['p', 'dev'],
      ['p', 'orchestrator:p'],
      ['p', 'old-t']
    ])
  })

  it("keeps each remaining workspace's view, Agent setup row and tabs, in sidebar order", () => {
    const plan = planReopen(record, board)
    expect(plan.workspaces).toEqual([
      {
        workspaceId: 'p',
        view: { kind: 'card', cardId: 'a' },
        agentSetupOpen: false,
        tabs: { items: [{ ref: { kind: 'folder', folder: '/p', path: 'a.ts' } }] }
      },
      // A view naming a card that won't start is dropped: the workspace shows its board.
      { workspaceId: 'r', agentSetupOpen: false },
      { workspaceId: 'q', view: { kind: 'agentSetup' }, agentSetupOpen: true }
    ])
  })

  it('starts no Orchestrator for an SSH workspace, nor a named shell that became temporary', () => {
    const plan = planReopen(
      {
        version: 1,
        savedAt: 1,
        workspaces: {
          s: {
            running: [
              { id: 'orchestrator:s', kind: 'orchestrator' },
              { id: 'sh', kind: 'shell' },
              { id: 'orchestrator:p', kind: 'orchestrator' }
            ]
          }
        }
      },
      {
        activeWorkspaceId: null,
        workspaces: [{ id: 's', host: 'box', cards: [], shells: [{ id: 'sh', temporary: true }] }]
      }
    )
    expect(plan.terminals).toEqual([])
  })

  it("starts an SSH workspace's temporary shell in its own folder, never a recorded one", () => {
    const plan = planReopen(
      {
        version: 1,
        savedAt: 1,
        workspaces: {
          s: { running: [{ id: 't', kind: 'temporary', name: 'Terminal 1', directory: '/local' }] }
        }
      },
      { activeWorkspaceId: null, workspaces: [{ id: 's', host: 'box', cards: [], shells: [] }] }
    )
    expect(plan.terminals).toEqual([
      { workspaceId: 's', entry: { id: 't', kind: 'temporary', name: 'Terminal 1' } }
    ])
  })

  it("keeps a temporary shell's view, the file editor and Agent setup (D1.5)", () => {
    const plan = planReopen(
      {
        version: 1,
        savedAt: 1,
        workspaces: {
          t: {
            running: [{ id: 'old-t', kind: 'temporary', name: 'Terminal 1' }],
            view: { kind: 'card', cardId: 'old-t' }
          },
          f: {
            running: [],
            view: { kind: 'files' },
            tabs: {
              active: '/f/a.ts',
              items: [{ ref: { kind: 'folder', folder: '/f', path: 'a.ts' } }]
            }
          },
          s: { running: [], view: { kind: 'agentSetup' } }
        }
      },
      {
        activeWorkspaceId: 't',
        workspaces: [
          { id: 't', cards: [], shells: [] },
          { id: 'f', cards: [], shells: [] },
          { id: 's', cards: [], shells: [] }
        ]
      }
    )
    expect(plan.workspaces.map((w) => [w.workspaceId, w.view])).toEqual([
      ['t', { kind: 'card', cardId: 'old-t' }],
      ['f', { kind: 'files' }],
      ['s', { kind: 'agentSetup' }]
    ])
  })

  it('never reopens a trigger shell (D1.2)', () => {
    const plan = planReopen(
      {
        version: 1,
        savedAt: 1,
        workspaces: {
          w: {
            running: [
              { id: 'build', kind: 'shell' },
              { id: 'dev', kind: 'shell' }
            ]
          }
        }
      },
      {
        activeWorkspaceId: 'w',
        workspaces: [
          {
            id: 'w',
            cards: [],
            shells: [
              { id: 'build', type: 'trigger' },
              { id: 'dev', type: 'shell' }
            ]
          }
        ]
      }
    )
    expect(plan.terminals.map((t) => t.entry.id)).toEqual(['dev'])
  })

  it("puts in focus only the active workspace's open terminal (D3, AC14)", () => {
    expect(planReopen(record, board).focus).toBeNull()
    expect(planReopen(record, { ...board, activeWorkspaceId: 'p' }).focus).toEqual({
      workspaceId: 'p',
      entry: { id: 'a', kind: 'card' }
    })
    expect(planReopen(record, { ...board, activeWorkspaceId: 'r' }).focus).toBeNull()
  })

  it('counts the terminals and files it would reopen (D8)', () => {
    expect(reopenCounts(planReopen(record, board))).toEqual({ terminals: 5, files: 1 })
  })

  it('brings back a Message board view and row (#85 D17), not a malformed row flag', () => {
    const read = validateReopenRecord({
      version: 1,
      savedAt: 1,
      workspaces: {
        m: { running: [], view: { kind: 'messages' }, messagesOpen: true },
        n: { running: [], messagesOpen: 'yes' }
      }
    })!
    expect(read.workspaces.n).toEqual({ running: [] })
    const plan = planReopen(read, {
      activeWorkspaceId: 'm',
      workspaces: [
        { id: 'm', cards: [], shells: [] },
        { id: 'n', cards: [], shells: [] }
      ]
    })
    expect(plan.workspaces).toEqual([
      { workspaceId: 'm', view: { kind: 'messages' }, agentSetupOpen: false, messagesOpen: true },
      { workspaceId: 'n', agentSetupOpen: false }
    ])
    expect(plan.focus).toBeNull()
  })
})
