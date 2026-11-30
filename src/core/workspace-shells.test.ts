import { describe, expect, it } from 'vitest'
import { findShellCard, listedShellCards, shellCards } from './workspace-shells'
import { type Workspace } from './workspace-store'

const workspace: Workspace = {
  id: 'w',
  name: 'alpha',
  directory: '/tmp/alpha',
  columns: [{ id: 'c', name: 'Backlog' }],
  cards: [],
  nextCardNumber: 1,
  defaultStartup: { kind: 'claude' },
  shells: [
    {
      id: 's1',
      name: 'Dev server',
      command: 'npm run dev',
      autostart: true,
      type: 'shell'
    }
  ],
  worktreeSetup: ''
}

describe('workspace shells as cards', () => {
  it('lists only the named shells, each typing its command, with no Default shell (#81 D1)', () => {
    expect(shellCards(workspace).map((c) => [c.id, c.title, c.startup])).toEqual([
      ['s1', 'Dev server', { kind: 'custom', command: 'npm run dev' }]
    ])
    expect(shellCards(workspace)[0]).toMatchObject({ directory: '/tmp/alpha' })
    expect(shellCards({ ...workspace, shells: [] })).toEqual([])
  })

  it('types nothing for a shell without a command', () => {
    const plain = { ...workspace.shells[0]!, command: '' }
    expect(shellCards({ ...workspace, shells: [plain] })[0]!.startup).toEqual({ kind: 'shell' })
  })

  it('marks a trigger with a command to exit after it, never a shell or one without', () => {
    const closing = (command: string, trigger: boolean): boolean | undefined =>
      shellCards({
        ...workspace,
        shells: [
          { id: 's1', name: 'Dev', command, autostart: false, type: trigger ? 'trigger' : 'shell' }
        ]
      })[0]!.exitAfterStartup
    expect(closing('npm run dev', true)).toBe(true)
    expect(closing('npm run dev', false)).toBeUndefined()
    expect(closing('', true)).toBeUndefined()
  })

  it('runs over SSH in an SSH workspace', () => {
    const remote = { ...workspace, host: 'devbox', directory: '~/api' }
    expect(shellCards(remote).every((c) => c.host === 'devbox' && c.directory === '~/api')).toBe(
      true
    )
  })

  it('finds a shell by id, never a Default shell (#81 D1)', () => {
    expect(findShellCard(workspace, 's1')?.title).toBe('Dev server')
    expect(findShellCard(workspace, 'default-shell:w')).toBeUndefined()
    expect(findShellCard(workspace, 'nope')).toBeUndefined()
  })
})

describe('a shell running in a worktree card', () => {
  const worktreeCard = {
    id: 'k1',
    columnId: 'c',
    title: 'Add search',
    directory: '/data/worktrees/alpha/add-search',
    worktree: {
      path: '/data/worktrees/alpha/add-search',
      branch: 'bikube/add-search',
      repo: '/tmp/alpha'
    },
    startup: { kind: 'shell' as const },
    agentSessionId: 'x',
    claudeStarted: false,
    startedAgents: []
  }
  const withRunIn = (runIn: string, over: Partial<Workspace> = {}): Workspace => ({
    ...workspace,
    cards: [worktreeCard, { ...worktreeCard, id: 'plain', worktree: undefined }],
    shells: [{ ...workspace.shells[0]!, runIn }],
    ...over
  })

  it("starts in that card's directory", () => {
    expect(findShellCard(withRunIn('k1'), 's1')?.directory).toBe('/data/worktrees/alpha/add-search')
  })

  it('starts in the workspace folder when the card is gone, has no worktree, or over SSH', () => {
    expect(findShellCard(withRunIn('gone'), 's1')?.directory).toBe('/tmp/alpha')
    expect(findShellCard(withRunIn('plain'), 's1')?.directory).toBe('/tmp/alpha')
    expect(findShellCard(withRunIn('k1', { host: 'devbox' }), 's1')?.directory).toBe('/tmp/alpha')
  })
})

describe('the shells the Shells tab lists (#67 D1)', () => {
  it('leaves temporary shells out, keeping the saved ones in order', () => {
    const withTemporary: Workspace = {
      ...workspace,
      shells: [
        {
          id: 't1',
          name: 'Terminal 1',
          command: '',
          autostart: false,
          type: 'shell',
          temporary: true
        },
        ...workspace.shells
      ]
    }
    expect(listedShellCards(withTemporary).map((c) => c.id)).toEqual(['s1'])
    // Every shell is still a terminal elsewhere (the sidebar tree, the palette).
    expect(shellCards(withTemporary).map((c) => c.id)).toEqual(['t1', 's1'])
  })
})

describe("a reopened temporary shell's folder (#84 D1.3)", () => {
  const temporary = (directory?: string): Workspace => ({
    ...workspace,
    shells: [
      {
        id: 't1',
        name: 'Terminal 2',
        command: '',
        autostart: false,
        type: 'shell',
        temporary: true,
        ...(directory !== undefined && { directory })
      }
    ]
  })

  it('starts in its folder, falling back to the workspace folder when that is gone', () => {
    expect(findShellCard(temporary('/tmp/x'), 't1')).toMatchObject({
      directory: '/tmp/x',
      fallbackDirectory: '/tmp/alpha'
    })
  })

  it('has no fallback in the workspace folder itself', () => {
    expect(findShellCard(temporary(), 't1')?.fallbackDirectory).toBeUndefined()
    expect(findShellCard(temporary('/tmp/alpha'), 't1')?.fallbackDirectory).toBeUndefined()
  })
})
