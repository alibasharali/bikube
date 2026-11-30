import { describe, expect, it } from 'vitest'
import { planReopen, type ReopenRecord, type ReopenRunning } from './reopen-record'
import { reopenLaunch, type ReopenLaunchDeps } from './reopen-launch'

/** Deps logging what the launch does, in order. */
function loggingDeps(overrides: Partial<ReopenLaunchDeps> = {}): {
  deps: ReopenLaunchDeps
  log: string[]
} {
  const log: string[] = []
  const deps: ReopenLaunchDeps = {
    isDirectory: async () => true,
    addTemporary: (workspaceId, name, directory) => {
      log.push(`add ${workspaceId}/${name} in ${directory ?? 'folder'}`)
      return `new-${name}`
    },
    pend: (workspaceId, entry: ReopenRunning) => log.push(`pend ${workspaceId}/${entry.id}`),
    showViews: (ids) => log.push(`views ${[...ids].map(([a, b]) => `${a}=${b}`).join(',')}`),
    start: (workspaceId, id) => log.push(`start ${workspaceId}/${id}`),
    ...overrides
  }
  return { deps, log }
}

describe('reopenLaunch (#84 D3, D9, AC14)', () => {
  const record: ReopenRecord = {
    version: 1,
    savedAt: 1,
    workspaces: {
      p: { running: [{ id: 'a', kind: 'card' }] },
      q: {
        running: [
          { id: 'b', kind: 'card' },
          { id: 'c', kind: 'card' }
        ],
        view: { kind: 'card', cardId: 'c' }
      }
    }
  }
  const board = {
    activeWorkspaceId: 'q',
    workspaces: [
      { id: 'p', cards: [{ id: 'a' }], shells: [] },
      { id: 'q', cards: [{ id: 'b' }, { id: 'c' }], shells: [] }
    ]
  }

  it("starts only the active workspace's shown terminal; the others are pending", async () => {
    const { deps, log } = loggingDeps()
    await reopenLaunch(planReopen(record, board), deps)
    expect(log).toEqual(['pend q/b', 'pend q/c', 'pend p/a', 'views ', 'start q/c'])
  })

  it('starts nothing when the active workspace shows no reopened terminal', async () => {
    const { deps, log } = loggingDeps()
    await reopenLaunch(planReopen(record, { ...board, activeWorkspaceId: 'p' }), deps)
    expect(log.filter((l) => l.startsWith('start'))).toEqual([])
  })

  it('adds each temporary shell again by name, unstarted, in its folder while it exists', async () => {
    const { deps, log } = loggingDeps({
      isDirectory: async (path) => path === '/tmp',
      addTemporary: (workspaceId, name, directory) => {
        log.push(`add ${workspaceId}/${name} in ${directory ?? 'folder'}`)
        return name === 'Terminal 4' ? null : `new-${name}`
      }
    })
    const ids = await reopenLaunch(
      planReopen(
        {
          version: 1,
          savedAt: 1,
          workspaces: {
            w: {
              running: [
                { id: 't2', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' },
                { id: 't3', kind: 'temporary', name: 'Terminal 3', directory: '/gone' },
                { id: 't4', kind: 'temporary', name: 'Terminal 4' }
              ],
              view: { kind: 'card', cardId: 't2' }
            }
          }
        },
        { activeWorkspaceId: 'w', workspaces: [{ id: 'w', cards: [], shells: [] }] }
      ),
      deps
    )
    expect(log).toEqual([
      'add w/Terminal 2 in /tmp',
      'pend w/new-Terminal 2',
      'add w/Terminal 3 in folder',
      'pend w/new-Terminal 3',
      'add w/Terminal 4 in folder',
      'views t2=new-Terminal 2,t3=new-Terminal 3',
      // The terminal in focus by its new id.
      'start w/new-Terminal 2'
    ])
    expect(ids).toEqual(
      new Map([
        ['t2', 'new-Terminal 2'],
        ['t3', 'new-Terminal 3']
      ])
    )
  })

  it('keeps a pending temporary shell with the folder it was added in (D6)', async () => {
    const pended: ReopenRunning[] = []
    const { deps } = loggingDeps({
      isDirectory: async () => false,
      pend: (_w, entry) => pended.push(entry)
    })
    await reopenLaunch(
      {
        workspaces: [],
        terminals: [
          {
            workspaceId: 'w',
            entry: { id: 't', kind: 'temporary', name: 'Terminal 1', directory: '/gone' }
          }
        ],
        focus: null
      },
      deps
    )
    expect(pended).toEqual([{ id: 'new-Terminal 1', kind: 'temporary', name: 'Terminal 1' }])
  })

  it('adds, shows and starts nothing more once cancelled (the app quitting)', async () => {
    const { deps, log } = loggingDeps({ cancelled: () => true })
    await reopenLaunch(planReopen(record, board), deps)
    expect(log).toEqual(['pend q/b', 'pend q/c', 'pend p/a'])
  })
})
