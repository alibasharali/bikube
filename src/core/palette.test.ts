import { describe, expect, it } from 'vitest'
import {
  filterPalette,
  findPaletteRow,
  matchScore,
  orchestratorPaletteRows,
  paletteItems,
  type ActionRow,
  type OpenView,
  type PaletteInput,
  type PaletteItems,
  type RowStatus
} from './palette'
import { defaultKeymap } from './keymap'
import { type Card, type Workspace, type WorkspaceState } from './workspace-store'

const COLUMNS = [
  { id: 'backlog', name: 'Backlog' },
  { id: 'progress', name: 'In Progress' },
  { id: 'review', name: 'Review' },
  { id: 'done', name: 'Done' }
]

function card(id: string, title: string, columnId = 'backlog', extra: Partial<Card> = {}): Card {
  return {
    id,
    columnId,
    title,
    directory: '/tmp',
    startup: { kind: 'shell' },
    agentSessionId: '',
    claudeStarted: false,
    startedAgents: [],
    ...extra
  }
}

function workspace(
  id: string,
  name: string,
  cards: Card[],
  extra: Partial<Workspace> = {}
): Workspace {
  return {
    id,
    name,
    directory: '/tmp',
    columns: COLUMNS,
    cards,
    nextCardNumber: 1,
    defaultStartup: { kind: 'shell' },
    shells: [],
    worktreeSetup: '',
    ...extra
  }
}

const stopped = (): RowStatus => ({ label: 'Stopped' })

function input(state: WorkspaceState, extra: Partial<PaletteInput> = {}): PaletteInput {
  return {
    state,
    status: stopped,
    view: null,
    theme: 'system',
    appTheme: 'default',
    defaultView: 'kanban',
    sidebarLayout: 'nested',
    keymap: defaultKeymap('linux'),
    platform: 'linux',
    waiting: [],
    ...extra
  }
}

describe('matchScore (#40 D4)', () => {
  it('matches each term as a case-insensitive subsequence, and nothing else', () => {
    expect(matchScore('flb', 'fix login bug Alpha', 'fix login bug')).not.toBeNull()
    expect(matchScore('flb', 'refactor billing Alpha', 'refactor billing')).toBeNull()
    expect(matchScore('alpha bill', 'refactor billing Alpha', 'refactor billing')).not.toBeNull()
    expect(matchScore('alpha bill', 'fix login bug Alpha', 'fix login bug')).toBeNull()
    expect(matchScore('qqq', 'fix login bug Alpha', 'fix login bug')).toBeNull()
    expect(matchScore('FLB', 'fix login bug', 'fix login bug')).not.toBeNull()
  })

  it('ranks a title prefix over a word start over contiguous over scattered', () => {
    const prefix = matchScore('dep', 'deploy api Beta', 'deploy api')!
    const wordStart = matchScore('dep', 'fix deps Beta', 'fix deps')!
    const contiguous = matchScore('dep', 'undeployed Beta', 'undeployed')!
    const scattered = matchScore('dep', 'do the pull Beta', 'do the pull')!
    expect(prefix).toBeGreaterThan(wordStart)
    expect(wordStart).toBeGreaterThan(contiguous)
    expect(contiguous).toBeGreaterThan(scattered)
  })

  it('sums the terms, ignores extra spaces and matches everything with an empty query', () => {
    const one = matchScore('fix', 'fix login bug', 'fix login bug')!
    const two = matchScore('  fix   login ', 'fix login bug', 'fix login bug')!
    expect(two).toBeGreaterThan(one)
    expect(matchScore('', 'anything', 'anything')).toBe(0)
  })

  it('counts a word start after punctuation such as a branch name', () => {
    const wordStart = matchScore('search', 'x bikube/search-index', 'x')!
    const contiguous = matchScore('earch', 'x bikube/search-index', 'x')!
    expect(wordStart).toBeGreaterThan(contiguous)
  })
})

describe('paletteItems card and shell rows (#40 D3, D5)', () => {
  const alpha = workspace('a', 'Alpha', [
    card('two', 'two', 'progress'),
    card('one', 'one'),
    card('one-b', 'one b')
  ])
  const beta = workspace('b', 'Beta', [card('three', 'three')], {
    shells: [
      {
        id: 's1',
        name: 'Dev server',
        command: 'npm run dev',
        autostart: false,
        type: 'shell'
      },
      {
        id: 's2',
        name: 'Tests',
        command: '',
        autostart: false,
        type: 'shell'
      }
    ]
  })
  const gamma = workspace('g', 'Gamma', [card('four', 'four')])

  it('lists the active workspace first, then sidebar order, column by column, top to bottom', () => {
    const items = paletteItems(input({ workspaces: [gamma, alpha, beta], activeId: 'a' }))
    expect(items.cards.map((r) => r.title)).toEqual(['one', 'one b', 'two', 'four', 'three'])
    expect(items.cards[0]).toMatchObject({
      kind: 'card',
      workspaceId: 'a',
      cardId: 'one',
      workspaceName: 'Alpha',
      statusLabel: 'Stopped'
    })
  })

  it("lists each workspace's shells in strip order, with no Default shell (#81 D1)", () => {
    const items = paletteItems(input({ workspaces: [alpha, beta], activeId: 'b' }))
    expect(items.shells.map((r) => [r.workspaceName, r.title, r.cardId])).toEqual([
      ['Beta', 'Dev server', 's1'],
      ['Beta', 'Tests', 's2']
    ])
    expect(items.shells.every((r) => r.kind === 'shell')).toBe(true)
  })

  it('shows a worktree branch, the live status label and the activity pill text', () => {
    const tree = card('wt', 'search', 'backlog', {
      worktree: { path: '/w', branch: 'bikube/search-index', repo: '/tmp' }
    })
    const state = {
      workspaces: [workspace('a', 'Alpha', [tree, card('r', 'agent')])],
      activeId: 'a'
    }
    const status = (id: string): RowStatus =>
      id === 'r' ? { label: 'Running', activity: 'question' } : { label: 'Stopped' }
    const [wt, running] = paletteItems(input(state, { status })).cards
    expect(wt).toMatchObject({ branch: 'bikube/search-index', statusLabel: 'Stopped' })
    expect(wt.activityText).toBeUndefined()
    expect(running).toMatchObject({ statusLabel: 'Running', activityText: 'Needs your answer' })
    expect(running.branch).toBeUndefined()
  })

  it('has no rows without workspaces', () => {
    const items = paletteItems(input({ workspaces: [], activeId: null }))
    expect(items.cards).toEqual([])
    expect(items.shells).toEqual([])
  })
})

describe('paletteItems actions (#40 D6)', () => {
  const alpha = workspace('a', 'Alpha', [card('c1', 'build')])
  const beta = workspace('b', 'Beta', [])
  const state: WorkspaceState = { workspaces: [alpha, beta], activeId: 'a' }
  const cardView: OpenView = {
    kind: 'card',
    workspaceId: 'a',
    cardId: 'c1',
    running: true,
    paneCount: 1,
    extraPaneFocused: false,
    focusedPaneHasScreen: true
  }
  const labels = (i: PaletteInput): string[] => paletteItems(i).actions.map((r) => r.label)
  const APP_ROWS = [
    'New card',
    'New shell',
    'View: Grid',
    'Sidebar: Split',
    'New workspace',
    'Agent setup',
    'Message board',
    'Architecture diagram',
    'Git',
    'Open Settings',
    'Theme: Dark',
    'Theme: Light',
    'App theme: Bikube',
    'App theme: Catppuccin',
    'App theme: Rosé Pine',
    'App theme: Nord',
    'App theme: Gruvbox',
    'Switch to workspace Beta'
  ]

  it("offers a running card's view actions and moves to every other column", () => {
    expect(labels(input(state, { view: cardView }))).toEqual([
      'Back to board',
      'Split right',
      'Split down',
      'Close card',
      'Toggle panel',
      'Find',
      'Copy command output',
      'Open in new window',
      'Rename card…',
      'Edit description…',
      'Move card to In Progress',
      'Move card to Review',
      'Move card to Done',
      ...APP_ROWS
    ])
  })

  it('offers Toggle panel and none of the other view actions on the board (#57 D4)', () => {
    expect(labels(input(state))).toEqual(['Toggle panel', ...APP_ROWS])
    const rows = paletteItems(input(state)).actions
    expect(rows[0]).toMatchObject({ action: { id: 'togglePanel' }, shortcut: 'Ctrl+Alt+B' })
  })

  it('offers Close pane with an extra pane focused and no splits at 4 panes', () => {
    const view = { ...cardView, paneCount: 4, extraPaneFocused: true }
    expect(labels(input(state, { view })).slice(0, 4)).toEqual([
      'Back to board',
      'Close pane',
      'Close card',
      'Toggle panel'
    ])
  })

  it('offers no splits or Close card for a stopped card', () => {
    const view = { ...cardView, running: false }
    expect(labels(input(state, { view })).slice(0, 8)).toEqual([
      'Back to board',
      'Toggle panel',
      'Find',
      'Copy command output',
      'Open in new window',
      'Rename card…',
      'Edit description…',
      'Move card to In Progress'
    ])
  })

  it('offers no Find when the focused pane has no screen (#35 D12)', () => {
    const view = { ...cardView, focusedPaneHasScreen: false }
    expect(labels(input(state, { view })).slice(0, 5)).toEqual([
      'Back to board',
      'Split right',
      'Split down',
      'Close card',
      'Toggle panel'
    ])
    expect(labels(input(state, { view }))).not.toContain('Find')
  })

  it('offers Copy command output after Find whenever the focused pane has a screen (#60 D5)', () => {
    const shown = labels(input(state, { view: cardView }))
    expect(shown.slice(shown.indexOf('Find'), shown.indexOf('Find') + 2)).toEqual([
      'Find',
      'Copy command output'
    ])
    const rows = paletteItems(input(state, { view: cardView })).actions
    expect(rows.find((r) => r.label === 'Copy command output')).toEqual({
      kind: 'action',
      action: { id: 'copyCommandOutput' },
      label: 'Copy command output',
      shortcut: 'Ctrl+Shift+A'
    })
    const mac = input(state, { view: cardView, keymap: defaultKeymap('darwin') })
    expect(paletteItems(mac).actions.find((r) => r.label === 'Copy command output')?.shortcut).toBe(
      'Shift+Cmd+A'
    )
    const stopped = labels(input(state, { view: { ...cardView, running: false } }))
    expect(stopped).toContain('Copy command output')
    const noScreen = { ...cardView, focusedPaneHasScreen: false }
    expect(labels(input(state, { view: noScreen }))).not.toContain('Copy command output')
    expect(labels(input(state))).not.toContain('Copy command output')
  })

  it('offers Edit description… for an open card, in the grid too, never for a shell (#69 D4)', () => {
    const rows = paletteItems(input(state, { view: cardView })).actions
    expect(rows.find((r) => r.label === 'Edit description…')).toEqual({
      kind: 'action',
      action: { id: 'editDescription' },
      label: 'Edit description…'
    })
    const grid: WorkspaceState = {
      ...state,
      workspaces: [{ ...alpha, view: 'grid' }, beta]
    }
    expect(labels(input(grid, { view: cardView }))).toContain('Edit description…')
    const shell: OpenView = { ...cardView, kind: 'shell', cardId: 'shell-a' }
    expect(labels(input(state, { view: shell }))).not.toContain('Edit description…')
    expect(labels(input(state))).not.toContain('Edit description…')
  })

  it('offers no moves for a shell', () => {
    const view: OpenView = { ...cardView, kind: 'shell', cardId: 'shell-a' }
    expect(labels(input(state, { view })).slice(0, 9)).toEqual([
      'Back to board',
      'Split right',
      'Split down',
      'Close card',
      'Toggle panel',
      'Find',
      'Copy command output',
      'Open in new window',
      'New card'
    ])
  })

  it('offers Zoom pane with its shortcut only when split or zoomed (#48 D7)', () => {
    expect(labels(input(state, { view: cardView }))).not.toContain('Zoom pane')
    const split = { ...cardView, paneCount: 3, extraPaneFocused: true }
    const rows = paletteItems(input(state, { view: split })).actions
    expect(rows.map((r) => r.label).slice(0, 9)).toEqual([
      'Back to board',
      'Split right',
      'Split down',
      'Close pane',
      'Close card',
      'Toggle panel',
      'Find',
      'Copy command output',
      'Zoom pane'
    ])
    expect(rows[8]).toMatchObject({ action: { id: 'zoomPane' }, shortcut: 'Ctrl+Shift+Enter' })
    // With panes to move between: Next pane, Previous pane and Equalize panes after it.
    expect(rows.slice(9, 12).map((r) => r.label)).toEqual([
      'Next pane',
      'Previous pane',
      'Equalize panes'
    ])
    expect(labels(input(state, { view: cardView }))).not.toContain('Next pane')
    expect(labels(input(state, { view: { ...cardView, zoomed: true } }))).toContain('Zoom pane')
  })

  it('offers Open in new window with its shortcut for an open card or shell, never on the board (#53 D6)', () => {
    const rows = paletteItems(input(state, { view: cardView })).actions
    const at = rows.findIndex((r) => r.label === 'Open in new window')
    expect(rows[at]).toMatchObject({ action: { id: 'openInWindow' }, shortcut: 'Ctrl+Shift+O' })
    // After the view's own actions, before Rename card…, Edit description… (#69 D4) and the moves.
    expect(rows[at - 1].label).toBe('Copy command output')
    expect(rows[at + 1].label).toBe('Rename card…')
    const shell: OpenView = { ...cardView, kind: 'shell', cardId: 'shell-a' }
    expect(labels(input(state, { view: shell }))).toContain('Open in new window')
    expect(labels(input(state, { view: { ...cardView, running: false } }))).toContain(
      'Open in new window'
    )
    expect(labels(input(state))).not.toContain('Open in new window')
  })

  it('offers Agent setup from the board and an open card, never while it shows (#68 D2)', () => {
    const rows = paletteItems(input(state)).actions
    expect(rows.find((r) => r.label === 'Agent setup')).toEqual({
      kind: 'action',
      action: { id: 'agentSetup' },
      label: 'Agent setup'
    })
    expect(labels(input(state, { view: cardView }))).toContain('Agent setup')
    // In front: Back goes to the board, and no panel shows to toggle.
    const shown = labels(input(state, { agentSetup: true }))
    expect(shown).not.toContain('Agent setup')
    expect(shown).not.toContain('Toggle panel')
    expect(shown[0]).toBe('Back to board')
    expect(labels(input({ workspaces: [], activeId: null }))).not.toContain('Agent setup')
  })

  it('offers the Message board from the board, an open card and Agent setup, Back while it shows (#85 D16, D17)', () => {
    const rows = paletteItems(input(state)).actions
    expect(rows.find((r) => r.label === 'Message board')).toEqual({
      kind: 'action',
      action: { id: 'messageBoard' },
      label: 'Message board'
    })
    const at = labels(input(state)).indexOf('Message board')
    expect(labels(input(state))[at - 1]).toBe('Agent setup')
    expect(labels(input(state, { view: cardView }))).toContain('Message board')
    expect(labels(input(state, { agentSetup: true }))).toContain('Message board')
    // In front: Back goes to the board, the panel beside it still toggles.
    const shown = labels(input(state, { messageBoard: true }))
    expect(shown).not.toContain('Message board')
    expect(shown.slice(0, 2)).toEqual(['Back to board', 'Toggle panel'])
    expect(shown).toContain('Agent setup')
    expect(labels(input({ workspaces: [], activeId: null }))).not.toContain('Message board')
  })

  it('offers only the app rows without workspaces, every theme but the current one', () => {
    expect(labels(input({ workspaces: [], activeId: null }, { theme: 'dark' }))).toEqual([
      'Sidebar: Split',
      'New workspace',
      'Open Settings',
      'Theme: System',
      'Theme: Light',
      'App theme: Bikube',
      'App theme: Catppuccin',
      'App theme: Rosé Pine',
      'App theme: Nord',
      'App theme: Gruvbox'
    ])
  })

  it('offers every app theme but the current one beside the Theme rows (#64 D9)', () => {
    const items = paletteItems(input(state, { appTheme: 'default' }))
    expect(filterPalette(items, 'app theme').actions.map((r) => r.label)).toEqual([
      'App theme: Bikube',
      'App theme: Catppuccin',
      'App theme: Rosé Pine',
      'App theme: Nord',
      'App theme: Gruvbox'
    ])
    const shown = labels(input(state, { appTheme: 'nord' }))
    expect(
      shown.slice(shown.indexOf('Theme: Light') + 1, shown.indexOf('Theme: Light') + 6)
    ).toEqual([
      'App theme: Default',
      'App theme: Bikube',
      'App theme: Catppuccin',
      'App theme: Rosé Pine',
      'App theme: Gruvbox'
    ])
    const nord = items.actions.find((r) => r.label === 'App theme: Nord')!
    expect(nord.action).toEqual({ id: 'appTheme', appTheme: 'nord' })
    expect(nord.shortcut).toBeUndefined()
  })

  it('carries what each row does', () => {
    const rows = paletteItems(input(state, { view: cardView })).actions
    const byLabel = (l: string): ActionRow => rows.find((r) => r.label === l)!
    expect(byLabel('Move card to Review').action).toEqual({ id: 'moveCard', columnId: 'review' })
    expect(byLabel('Theme: Light').action).toEqual({ id: 'theme', theme: 'light' })
    expect(byLabel('Switch to workspace Beta').action).toEqual({
      id: 'switchWorkspace',
      workspaceId: 'b'
    })
    expect(byLabel('Back to board').action).toEqual({ id: 'back' })
  })

  it('shows shortcuts from the current keymap and Mod+digit for the first nine workspaces', () => {
    const many = Array.from({ length: 11 }, (_, i) => workspace(`w${i}`, `W${i + 1}`, []))
    const keymap = { ...defaultKeymap('darwin'), back: 'Ctrl+Alt+K' }
    const rows = paletteItems(
      input(
        { workspaces: [...many, alpha], activeId: 'a' },
        { view: { ...cardView, extraPaneFocused: true }, keymap, platform: 'darwin' }
      )
    ).actions
    const shortcut = (l: string): string | undefined => rows.find((r) => r.label === l)?.shortcut
    expect(shortcut('Back to board')).toBe('Ctrl+Alt+K')
    expect(shortcut('Split right')).toBe('Cmd+D')
    expect(shortcut('Split down')).toBe('Shift+Cmd+D')
    expect(shortcut('Close pane')).toBe('Cmd+W')
    expect(shortcut('Close card')).toBe('Shift+Cmd+W')
    expect(shortcut('Toggle panel')).toBe('Alt+Cmd+B')
    expect(shortcut('Find')).toBe('Cmd+F')
    expect(shortcut('Open Settings')).toBe('Cmd+,')
    expect(shortcut('New shell')).toBe('Cmd+T')
    expect(shortcut('Move card to Review')).toBeUndefined()
    expect(shortcut('New card')).toBeUndefined()
    expect(shortcut('Theme: Dark')).toBeUndefined()
    expect(shortcut('Switch to workspace W1')).toBe('Cmd+1')
    expect(shortcut('Switch to workspace W9')).toBe('Cmd+9')
    expect(shortcut('Switch to workspace W10')).toBeUndefined()
    expect(rows.filter((r) => r.label.startsWith('Switch')).length).toBe(11)
  })

  it('shows Ctrl+<n> off macOS', () => {
    const rows = paletteItems(input(state)).actions
    expect(rows.find((r) => r.label === 'Switch to workspace Beta')?.shortcut).toBe('Ctrl+2')
  })
})

describe('paletteItems Next waiting card (#41 D7)', () => {
  const alpha = workspace('a', 'Alpha', [card('c1', 'build')])
  const beta = workspace('b', 'Beta', [card('c2', 'test')])
  const state: WorkspaceState = { workspaces: [alpha, beta], activeId: 'a' }
  const labels = (i: PaletteInput): string[] => paletteItems(i).actions.map((r) => r.label)
  const view: OpenView = {
    kind: 'card',
    workspaceId: 'a',
    cardId: 'c1',
    running: true,
    paneCount: 1,
    extraPaneFocused: false,
    focusedPaneHasScreen: true
  }

  it('lists the row after New shell with its shortcut while a card waits', () => {
    const i = input(state, { waiting: ['c2'] })
    const shown = labels(i)
    expect(shown.slice(shown.indexOf('New shell'), shown.indexOf('New workspace'))).toEqual([
      'New shell',
      'Next waiting card',
      'View: Grid',
      'Sidebar: Split'
    ])
    expect(paletteItems(i).actions.find((r) => r.label === 'Next waiting card')).toEqual({
      kind: 'action',
      action: { id: 'nextWaiting' },
      label: 'Next waiting card',
      shortcut: 'Ctrl+Shift+J'
    })
    const mac = input(state, { waiting: ['c2'], keymap: defaultKeymap('darwin') })
    expect(paletteItems(mac).actions.find((r) => r.label === 'Next waiting card')?.shortcut).toBe(
      'Cmd+J'
    )
  })

  it('is not listed when nothing would open: none waiting, only the open card, a deleted one', () => {
    expect(labels(input(state))).not.toContain('Next waiting card')
    expect(labels(input(state, { waiting: ['c1'], view }))).not.toContain('Next waiting card')
    expect(labels(input(state, { waiting: ['gone'] }))).not.toContain('Next waiting card')
    expect(labels(input(state, { waiting: ['c1', 'c2'], view }))).toContain('Next waiting card')
  })

  it('is listed without an active workspace, where New shell would be', () => {
    const none: WorkspaceState = { workspaces: [alpha, beta], activeId: null }
    const shown = labels(input(none, { waiting: ['c2'] }))
    expect(shown.slice(0, 3)).toEqual(['Next waiting card', 'Sidebar: Split', 'New workspace'])
  })
})

describe('filterPalette (#40 D4)', () => {
  const alpha = workspace('a', 'Alpha', [card('f', 'fix login bug'), card('r', 'refactor billing')])
  const beta = workspace('b', 'Beta', [card('bb', 'billing report')])
  const state: WorkspaceState = { workspaces: [alpha, beta], activeId: 'a' }
  const titles = (items: PaletteItems): string[] => items.cards.map((r) => r.title)

  it('keeps every row in order with an empty or blank query', () => {
    const items = paletteItems(input(state))
    expect(filterPalette(items, '')).toEqual(items)
    expect(filterPalette(items, '   ')).toEqual(items)
  })

  it('matches cards by title and workspace name, term by term', () => {
    const items = paletteItems(input(state))
    expect(titles(filterPalette(items, 'flb'))).toEqual(['fix login bug'])
    expect(titles(filterPalette(items, 'alpha bill'))).toEqual(['refactor billing'])
    const none = filterPalette(items, 'qqq')
    expect([...none.cards, ...none.shells, ...none.actions]).toEqual([])
  })

  it('matches a worktree branch and the activity text', () => {
    const tree = card('wt', 'index work', 'backlog', {
      worktree: { path: '/w', branch: 'bikube/search-index', repo: '/tmp' }
    })
    const s = { workspaces: [workspace('a', 'Alpha', [tree, card('q', 'agent')])], activeId: 'a' }
    const status = (id: string): RowStatus =>
      id === 'q' ? { label: 'Running', activity: 'question' } : { label: 'Stopped' }
    const items = paletteItems(input(s, { status }))
    expect(titles(filterPalette(items, 'search-index'))).toEqual(['index work'])
    // `needs` is scattered through the worktree card's text, a word start in the activity text.
    expect(filterPalette(items, 'needs').cards[0]).toMatchObject({
      title: 'agent',
      activityText: 'Needs your answer'
    })
    expect(titles(filterPalette(items, 'running'))).toEqual(['agent'])
  })

  it('matches actions by their label', () => {
    const items = paletteItems(input(state))
    expect(filterPalette(items, 'theme dark').actions.map((r) => r.label)).toEqual(['Theme: Dark'])
  })

  it('sorts each section by score, ties keeping the empty-query order', () => {
    const items = paletteItems(input(state))
    // 'billing report' starts with `bill`; 'refactor billing' only has it at a word start.
    expect(titles(filterPalette(items, 'bill'))).toEqual(['billing report', 'refactor billing'])
    // `i` is inside a word in every title: equal scores keep the order.
    expect(titles(filterPalette(items, 'i'))).toEqual([
      'fix login bug',
      'refactor billing',
      'billing report'
    ])
  })
})

describe('paletteItems workspace view', () => {
  it("offers the active workspace's other view, and no column moves in the grid", () => {
    const alpha = workspace('a', 'Alpha', [card('c1', 'build')])
    const kanban = paletteItems(input({ workspaces: [alpha], activeId: 'a' })).actions
    expect(kanban.find((r) => r.action.id === 'workspaceView')).toEqual({
      kind: 'action',
      action: { id: 'workspaceView', view: 'grid' },
      label: 'View: Grid'
    })
    const grid: WorkspaceState = { workspaces: [{ ...alpha, view: 'grid' }], activeId: 'a' }
    const view: OpenView = {
      kind: 'card',
      workspaceId: 'a',
      cardId: 'c1',
      running: true,
      paneCount: 1,
      extraPaneFocused: false,
      focusedPaneHasScreen: true
    }
    const rows = paletteItems(input(grid, { view })).actions
    expect(rows.find((r) => r.action.id === 'workspaceView')?.label).toBe('View: Kanban')
    expect(rows.some((r) => r.action.id === 'moveCard')).toBe(false)
    // Without its own view, the workspace follows Settings' Default view.
    const followsGrid = paletteItems(
      input({ workspaces: [alpha], activeId: 'a' }, { defaultView: 'grid' })
    )
    expect(followsGrid.actions.find((r) => r.action.id === 'workspaceView')?.label).toBe(
      'View: Kanban'
    )
    expect(
      paletteItems(input({ workspaces: [], activeId: null })).actions.map((r) => r.label)
    ).not.toContain('View: Grid')
  })
})

describe('paletteItems sidebar layout (#79 D1)', () => {
  const alpha = workspace('a', 'Alpha', [])
  const state: WorkspaceState = { workspaces: [alpha], activeId: 'a' }
  const labels = (i: PaletteInput): string[] => paletteItems(i).actions.map((r) => r.label)

  it('offers the other layout right after the View row', () => {
    const nested = paletteItems(input(state, { sidebarLayout: 'nested' })).actions
    const row = nested.find((r) => r.action.id === 'sidebarLayout')
    expect(row).toEqual({
      kind: 'action',
      action: { id: 'sidebarLayout', layout: 'split' },
      label: 'Sidebar: Split'
    })
    const shown = labels(input(state, { sidebarLayout: 'nested' }))
    expect(shown[shown.indexOf('View: Grid') + 1]).toBe('Sidebar: Split')
    expect(shown).not.toContain('Sidebar: Nested')
    const split = labels(input(state, { sidebarLayout: 'split' }))
    expect(split).toContain('Sidebar: Nested')
    expect(split).not.toContain('Sidebar: Split')
  })

  it('offers it without workspaces too, before New workspace', () => {
    const shown = labels(input({ workspaces: [], activeId: null }, { sidebarLayout: 'split' }))
    expect(shown.slice(0, 2)).toEqual(['Sidebar: Nested', 'New workspace'])
  })
})

describe('paletteItems Orchestrator rows (#81 D5, D10, AC3, AC14)', () => {
  const alpha = workspace('a', 'Alpha', [])
  const state: WorkspaceState = { workspaces: [alpha], activeId: 'a' }
  const labels = (i: PaletteInput): string[] => paletteItems(i).actions.map((r) => r.label)

  it('lists Open orchestrator after New shell with its shortcut, and New conversation once it has one', () => {
    const shown = labels(input(state, { orchestrator: { conversation: false } }))
    expect(shown.slice(shown.indexOf('New shell'), shown.indexOf('View: Grid'))).toEqual([
      'New shell',
      'Open orchestrator'
    ])
    const rows = paletteItems(input(state, { orchestrator: { conversation: true } })).actions
    expect(rows.find((r) => r.label === 'Open orchestrator')).toEqual({
      kind: 'action',
      action: { id: 'openOrchestrator' },
      label: 'Open orchestrator',
      shortcut: 'Ctrl+Alt+O'
    })
    expect(rows.find((r) => r.label === 'Orchestrator: New conversation')?.action).toEqual({
      id: 'orchestratorNewConversation'
    })
  })

  it('lists neither for a workspace without one (an SSH workspace)', () => {
    const shown = labels(input(state))
    expect(shown).not.toContain('Open orchestrator')
    expect(shown).not.toContain('Orchestrator: New conversation')
  })
})

describe('orchestratorPaletteRows and findPaletteRow (#81 D23, AC12)', () => {
  const alpha = workspace('a', 'A', [card('c1', 'build')])
  const beta = workspace('b', 'B', [card('c2', 'test')], {
    shells: [{ id: 's1', name: 'Dev', command: 'npm run dev', autostart: false, type: 'shell' }]
  })
  const state: WorkspaceState = { workspaces: [alpha, beta], activeId: 'a' }
  const splitView: OpenView = {
    kind: 'card',
    workspaceId: 'a',
    cardId: 'c1',
    running: true,
    paneCount: 2,
    extraPaneFocused: true,
    focusedPaneHasScreen: true,
    zoomed: false
  }
  const labels = (i: PaletteInput): string[] =>
    orchestratorPaletteRows(paletteItems(i)).map((r) => r.label)
  const OPEN_VIEW_ROWS = [
    'Back to board',
    'Split right',
    'Split down',
    'Close pane',
    'Close card',
    'Find',
    'Copy command output',
    'Zoom pane',
    'Next pane',
    'Previous pane',
    'Equalize panes',
    'Rename card…',
    'Open in new window',
    'Edit description…',
    'Move card to In Progress'
  ]

  it("lists the palette's action rows but those acting on the open card or pane, and no card or shell rows", () => {
    const all = paletteItems(
      input(state, { view: splitView, orchestrator: { conversation: true } })
    )
    for (const label of OPEN_VIEW_ROWS) {
      expect(all.actions.map((r) => r.label)).toContain(label)
    }
    const shown = labels(input(state, { view: splitView, orchestrator: { conversation: true } }))
    for (const label of OPEN_VIEW_ROWS) expect(shown).not.toContain(label)
    expect(shown).toEqual(
      all.actions
        .map((r) => r.label)
        .filter((label) => !OPEN_VIEW_ROWS.includes(label) && !label.startsWith('Move card to'))
    )
    expect(shown).toEqual(
      expect.arrayContaining([
        'Toggle panel',
        'New card',
        'Open orchestrator',
        'Orchestrator: New conversation',
        'Agent setup',
        'Open Settings',
        'Switch to workspace B'
      ])
    )
    expect(shown.filter((label) => label.startsWith('Move card to'))).toEqual([])
    for (const title of ['build', 'test', 'Dev']) expect(shown).not.toContain(title)
  })

  it('lists no Back while Agent setup shows, and the same rows as the palette on the board', () => {
    expect(labels(input(state, { agentSetup: true }))).not.toContain('Back to board')
    expect(labels(input(state))).toEqual(paletteItems(input(state)).actions.map((r) => r.label))
  })

  it('finds a listed row by its label, case-insensitively after trimming', () => {
    const rows = orchestratorPaletteRows(paletteItems(input(state, { view: splitView })))
    expect(findPaletteRow(rows, '  switch to workspace b ')?.action).toEqual({
      id: 'switchWorkspace',
      workspaceId: 'b'
    })
    expect(findPaletteRow(rows, 'AGENT SETUP')?.action).toEqual({ id: 'agentSetup' })
    expect(findPaletteRow(rows, 'nope')).toBeUndefined()
    expect(findPaletteRow(rows, 'Agent')).toBeUndefined()
    expect(findPaletteRow(rows, 'Close card')).toBeUndefined()
    expect(findPaletteRow(rows, '')).toBeUndefined()
  })
})

describe('paletteItems file editor rows (#83 D15, AC11)', () => {
  const alpha = workspace('a', 'Alpha', [card('c1', 'build')])
  const beta = workspace('b', 'Beta', [])
  const state: WorkspaceState = { workspaces: [alpha, beta], activeId: 'a' }
  const tab = (
    id: string
  ): { id: string; ref: { kind: 'folder'; folder: string; path: string } } => ({
    id,
    ref: { kind: 'folder', folder: '/tmp', path: id.slice(5) }
  })
  const files = {
    a: { tabs: [tab('/tmp/src/a.ts'), tab('/tmp/README.md')], activeId: '/tmp/README.md' },
    b: { tabs: [tab('/tmp/b.md')], activeId: '/tmp/b.md' }
  }
  const labels = (i: PaletteInput): string[] => paletteItems(i).actions.map((r) => r.label)
  const EDITOR_ROWS = ['Save file', 'Close tab', 'Toggle wrap', 'Open in VS Code']

  it("lists every open file after the shells, the active workspace's first, by its name", () => {
    const items = paletteItems(input({ ...state, activeId: 'b' }, { files }))
    expect(items.files.map((r) => [r.title, r.workspaceName, r.tabId])).toEqual([
      ['b.md', 'Beta', '/tmp/b.md'],
      ['a.ts', 'Alpha', '/tmp/src/a.ts'],
      ['README.md', 'Alpha', '/tmp/README.md']
    ])
    expect(items.files[0]).toMatchObject({ kind: 'file', workspaceId: 'b' })
    expect(paletteItems(input(state)).files).toEqual([])
  })

  it('matches a file row by its name and workspace', () => {
    const items = paletteItems(input(state, { files }))
    expect(filterPalette(items, 'beta').files.map((r) => r.title)).toEqual(['b.md'])
    expect(filterPalette(items, 'a.ts').files.map((r) => r.title)).toEqual(['a.ts'])
  })

  it("lists the editor's rows while its view shows, Markdown's other mode for a Markdown tab", () => {
    const md = labels(
      input(state, { files, editor: { markdown: 'preview', text: true }, externalEditor: 'vscode' })
    )
    for (const label of [
      ...EDITOR_ROWS,
      'Markdown: Edit',
      'Back to board',
      'Find',
      'Toggle panel'
    ]) {
      expect(md).toContain(label)
    }
    expect(md).not.toContain('Markdown: Preview')
    const edit = labels(input(state, { files, editor: { markdown: 'edit', text: true } }))
    expect(edit).toContain('Markdown: Preview')
    expect(edit).not.toContain('Markdown: Edit')
    const ts = labels(
      input(state, { files, editor: { markdown: null, text: true }, externalEditor: 'zed' })
    )
    expect(ts).toContain('Open in Zed')
    expect(ts.filter((l) => l.startsWith('Markdown:'))).toEqual([])
    const picture = labels(input(state, { files, editor: { markdown: null, text: false } }))
    expect(picture).not.toContain('Find')
    expect(picture).toContain('Toggle wrap')
    const rows = paletteItems(input(state, { files, editor: { markdown: null, text: true } }))
    expect(rows.actions.find((r) => r.label === 'Save file')).toMatchObject({
      action: { id: 'saveFile' },
      shortcut: 'Ctrl+S'
    })
    expect(rows.actions.find((r) => r.label === 'Close tab')).toMatchObject({
      action: { id: 'closeTab' },
      shortcut: defaultKeymap('linux').closePane
    })
  })

  it('lists none of them on the board', () => {
    const shown = labels(input(state, { files }))
    for (const label of [...EDITOR_ROWS, 'Markdown: Edit', 'Markdown: Preview']) {
      expect(shown).not.toContain(label)
    }
  })

  it("leaves the editor's rows and the file rows out of board palette", () => {
    const shown = orchestratorPaletteRows(
      paletteItems(input(state, { files, editor: { markdown: 'preview', text: true } }))
    ).map((r) => r.label)
    for (const label of [...EDITOR_ROWS, 'Markdown: Edit', 'Back to board', 'Find']) {
      expect(shown).not.toContain(label)
    }
    for (const name of ['a.ts', 'README.md', 'b.md']) expect(shown).not.toContain(name)
    expect(shown).toContain('Toggle panel')
  })
})
