import { describe, expect, it } from 'vitest'
import { planReopen, type ReopenRecord } from './reopen-record'
import { runReopenStarts, type ReopenStartDeps } from './reopen-launch'

/** Deps whose starts wait until released, logging each start as it begins. */
function deferredDeps(overrides: Partial<ReopenStartDeps> = {}): {
  deps: ReopenStartDeps
  log: string[]
  release: () => void
} {
  const log: string[] = []
  const pending: Array<() => void> = []
  const deps: ReopenStartDeps = {
    isRunning: () => false,
    isDirectory: async () => true,
    start: (workspaceId, id, kind) => {
      log.push(`${kind} ${workspaceId}/${id}`)
      return new Promise<void>((resolve) => pending.push(resolve))
    },
    startTemporary: (workspaceId, name, directory) => {
      log.push(`temporary ${workspaceId}/${name} in ${directory ?? 'folder'}`)
      return new Promise<string>((resolve) => pending.push(() => resolve(`new-${name}`)))
    },
    ...overrides
  }
  return { deps, log, release: () => pending.shift()?.() }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('runReopenStarts (#84 D3, AC14)', () => {
  it("starts one at a time, the active workspace's first, each after the previous one settled", async () => {
    const record: ReopenRecord = {
      version: 1,
      savedAt: 1,
      workspaces: {
        p: { running: [{ id: 'a', kind: 'card' }] },
        q: {
          running: [
            { id: 'b', kind: 'card' },
            { id: 'c', kind: 'card' }
          ]
        }
      }
    }
    const plan = planReopen(record, {
      activeWorkspaceId: 'q',
      workspaces: [
        { id: 'p', cards: [{ id: 'a' }], shells: [] },
        { id: 'q', cards: [{ id: 'b' }, { id: 'c' }], shells: [] }
      ]
    })
    const { deps, log, release } = deferredDeps()
    const done = runReopenStarts(plan.starts, deps)
    await flush()
    expect(log).toEqual(['card q/b'])
    release()
    await flush()
    expect(log).toEqual(['card q/b', 'card q/c'])
    release()
    await flush()
    expect(log).toEqual(['card q/b', 'card q/c', 'card p/a'])
    release()
    await done
  })

  it('goes on after a failed start', async () => {
    const log: string[] = []
    await runReopenStarts(
      [
        { workspaceId: 'w', entry: { id: 'a', kind: 'card' } },
        { workspaceId: 'w', entry: { id: 'b', kind: 'card' } }
      ],
      {
        ...deferredDeps().deps,
        start: async (_w, id) => {
          log.push(id)
          if (id === 'a') throw new Error('refused')
        }
      }
    )
    expect(log).toEqual(['a', 'b'])
  })

  it('starts nothing more once cancelled (the app quitting)', async () => {
    const log: string[] = []
    let quitting = false
    await runReopenStarts(
      [
        { workspaceId: 'w', entry: { id: 'a', kind: 'card' } },
        { workspaceId: 'w', entry: { id: 't', kind: 'temporary', name: 'Terminal 1' } }
      ],
      {
        ...deferredDeps().deps,
        cancelled: () => quitting,
        start: async (_w, id) => {
          log.push(id)
          quitting = true
        },
        startTemporary: async (_w, name) => {
          log.push(name)
          return null
        }
      }
    )
    expect(log).toEqual(['a'])
  })

  it('skips a terminal already running, such as an autostart shell started first', async () => {
    const log: string[] = []
    await runReopenStarts(
      [
        { workspaceId: 'w', entry: { id: 'dev', kind: 'shell' } },
        { workspaceId: 'w', entry: { id: 'orchestrator:w', kind: 'orchestrator' } }
      ],
      {
        ...deferredDeps().deps,
        isRunning: (id) => id === 'dev',
        start: async (_w, id, kind) => {
          log.push(`${kind} ${id}`)
        }
      }
    )
    expect(log).toEqual(['orchestrator orchestrator:w'])
  })

  it('starts a temporary shell by its name in its directory while it exists, else the folder', async () => {
    const log: string[] = []
    const ids = await runReopenStarts(
      [
        {
          workspaceId: 'w',
          entry: { id: 't2', kind: 'temporary', name: 'Terminal 2', directory: '/tmp' }
        },
        {
          workspaceId: 'w',
          entry: { id: 't3', kind: 'temporary', name: 'Terminal 3', directory: '/gone' }
        },
        { workspaceId: 'w', entry: { id: 't4', kind: 'temporary', name: 'Terminal 4' } }
      ],
      {
        ...deferredDeps().deps,
        isDirectory: async (path) => path === '/tmp',
        startTemporary: async (_w, name, directory) => {
          log.push(`${name} in ${directory ?? 'folder'}`)
          return name === 'Terminal 4' ? null : `new-${name}`
        }
      }
    )
    expect(log).toEqual(['Terminal 2 in /tmp', 'Terminal 3 in folder', 'Terminal 4 in folder'])
    // The new shells' ids by the record's, for what follows the starts (S3's views and panes).
    expect(ids).toEqual(
      new Map([
        ['t2', 'new-Terminal 2'],
        ['t3', 'new-Terminal 3']
      ])
    )
  })

  it('follows each start (or one already running) with its panes and view before the next', async () => {
    const log: string[] = []
    await runReopenStarts(
      [
        { workspaceId: 'w', entry: { id: 'a', kind: 'card' } },
        { workspaceId: 'w', entry: { id: 'dev', kind: 'shell' } },
        { workspaceId: 'w', entry: { id: 't2', kind: 'temporary', name: 'Terminal 2' } },
        { workspaceId: 'w', entry: { id: 't3', kind: 'temporary', name: 'Terminal 3' } }
      ],
      {
        ...deferredDeps().deps,
        isRunning: (id) => id === 'dev',
        start: async (_w, id) => {
          log.push(`start ${id}`)
        },
        startTemporary: async (_w, name) => {
          log.push(`start ${name}`)
          return name === 'Terminal 3' ? null : `new-${name}`
        },
        afterStart: async (workspaceId, entry, id) => {
          await flush()
          log.push(`after ${workspaceId}/${entry.id} as ${id}`)
        }
      }
    )
    expect(log).toEqual([
      'start a',
      'after w/a as a',
      'after w/dev as dev',
      'start Terminal 2',
      'after w/t2 as new-Terminal 2',
      'start Terminal 3'
    ])
  })
})
