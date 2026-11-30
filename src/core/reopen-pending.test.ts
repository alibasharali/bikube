import { describe, expect, it } from 'vitest'
import type { ReopenLayout } from './reopen-record'
import { ReopenPending, type ReopenPendingDeps } from './reopen-pending'

const layout: ReopenLayout = {
  tree: {
    kind: 'split',
    direction: 'right',
    first: { kind: 'leaf', id: 'main' },
    second: { kind: 'leaf', id: 'p1' }
  },
  focused: 'p1',
  panes: { p1: { directory: '/tmp' } }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function pendingWith(overrides: Partial<ReopenPendingDeps> = {}): {
  pending: ReopenPending
  log: string[]
  spawn: (ok?: boolean) => void
} {
  const log: string[] = []
  const spawns: Array<(ok: boolean) => void> = []
  const pending = new ReopenPending({
    isRunning: () => false,
    whenSpawned: (id) => {
      log.push(`wait ${id}`)
      return new Promise<boolean>((resolve) => spawns.push(resolve))
    },
    restoreLayout: async (workspaceId, id) => {
      log.push(`layout ${workspaceId}/${id}`)
    },
    ...overrides
  })
  return { pending, log, spawn: (ok = true) => spawns.shift()?.(ok) }
}

describe('ReopenPending (#84 D3, AC14)', () => {
  it('lists pending terminals until they start, notifying each change', () => {
    const { pending } = pendingWith()
    let changes = 0
    pending.subscribe(() => changes++)
    pending.add('w', { id: 'a', kind: 'card' })
    pending.add('w', { id: 'b', kind: 'card' })
    expect(pending.has('a')).toBe(true)
    expect(pending.list().map((p) => p.entry.id)).toEqual(['a', 'b'])
    expect(pending.starting('a')).toBe(true)
    expect(pending.has('a')).toBe(false)
    expect(pending.starting('a')).toBe(false)
    expect(changes).toBe(3)
  })

  it('brings the layout back once the main pane spawned, once', async () => {
    const { pending, log, spawn } = pendingWith()
    pending.add('w', { id: 'b', kind: 'card', layout })
    pending.starting('b')
    pending.starting('b')
    await flush()
    expect(log).toEqual(['wait b'])
    spawn()
    await flush()
    expect(log).toEqual(['wait b', 'layout w/b'])
  })

  it('brings no layout back for a start that never spawned', async () => {
    const { pending, log, spawn } = pendingWith()
    pending.add('w', { id: 'b', kind: 'card', layout })
    pending.starting('b')
    spawn(false)
    await flush()
    expect(log).toEqual(['wait b'])
  })

  it('takes one already running (an autostart shell) as started, its layout back', async () => {
    const { pending, log, spawn } = pendingWith({ isRunning: (id) => id === 'dev' })
    pending.add('w', { id: 'dev', kind: 'shell', layout })
    expect(pending.has('dev')).toBe(false)
    spawn()
    await flush()
    expect(log).toEqual(['wait dev', 'layout w/dev'])
  })

  it('forgets a closed one without starting it', () => {
    const { pending, log } = pendingWith()
    pending.add('w', { id: 't', kind: 'temporary', name: 'Terminal 1' })
    expect(pending.forget('t')).toEqual({
      workspaceId: 'w',
      entry: { id: 't', kind: 'temporary', name: 'Terminal 1' }
    })
    expect(pending.has('t')).toBe(false)
    expect(pending.forget('t')).toBeUndefined()
    expect(log).toEqual([])
  })
})
