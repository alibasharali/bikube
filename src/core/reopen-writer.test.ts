import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReopenRecord } from './reopen-record'
import {
  REOPEN_WRITE_DELAY_MS,
  ReopenWriter,
  reopenWriteMode,
  type ReopenWriteMode
} from './reopen-writer'

const record = (ids: string[], savedAt = 0): ReopenRecord => ({
  version: 1,
  savedAt,
  workspaces: ids.length ? { w: { running: ids.map((id) => ({ id, kind: 'card' })) } } : {}
})

describe('reopenWriteMode (#84 D7, D8)', () => {
  it('writes while on, or while off and the offer is still to come; else deletes', () => {
    expect(reopenWriteMode({ reopenAtLaunch: true, reopenAsked: true })).toBe('write')
    expect(reopenWriteMode({ reopenAtLaunch: true, reopenAsked: false })).toBe('write')
    expect(reopenWriteMode({ reopenAtLaunch: false, reopenAsked: false })).toBe('write')
    expect(reopenWriteMode({ reopenAtLaunch: false, reopenAsked: true })).toBe('delete')
  })
})

describe('ReopenWriter (#84 D6)', () => {
  let running: string[]
  let now: number
  let mode: ReopenWriteMode
  let saved: ReopenRecord[]
  let removed: number
  let writer: ReopenWriter

  beforeEach(() => {
    vi.useFakeTimers()
    running = []
    now = 0
    mode = 'write'
    saved = []
    removed = 0
    writer = new ReopenWriter({
      build: () => record(running, now),
      save: (r) => saved.push(r),
      remove: () => removed++,
      mode: () => mode
    })
  })
  afterEach(() => vi.useRealTimers())

  it('writes 1 s after the last change, not for a check that changed nothing', () => {
    writer.start()
    running = ['a']
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS - 100)
    running = ['a', 'b']
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS - 100)
    expect(saved).toEqual([])
    now = 5
    writer.check()
    vi.advanceTimersByTime(100)
    expect(saved).toEqual([record(['a', 'b'], 5)])
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS * 3)
    expect(saved).toHaveLength(1)
  })

  it("holds every write, the quit's too, until the launch is restored (D6)", async () => {
    let restored = (): void => {}
    writer.start({ after: new Promise<void>((resolve) => (restored = resolve)) })
    running = ['a']
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS * 2)
    expect(saved).toEqual([])
    restored()
    await vi.advanceTimersByTimeAsync(0)
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS)
    expect(saved).toEqual([record(['a'])])
  })

  it('writes nothing at a quit while the launch is still being restored, nor after', async () => {
    let restored = (): void => {}
    writer.start({ after: new Promise<void>((resolve) => (restored = resolve)) })
    running = ['a']
    writer.quit()
    restored()
    await vi.advanceTimersByTimeAsync(REOPEN_WRITE_DELAY_MS * 2)
    expect(saved).toEqual([])
    expect(removed).toBe(0)
  })

  it('deletes in delete mode only once the launch is restored', async () => {
    mode = 'delete'
    let restored = (): void => {}
    writer.start({ after: new Promise<void>((resolve) => (restored = resolve)) })
    expect(removed).toBe(0)
    restored()
    await vi.advanceTimersByTimeAsync(0)
    expect(removed).toBe(1)
  })

  it('writes nothing before it starts', () => {
    running = ['a']
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS * 2)
    expect(saved).toEqual([])
  })

  it('writes once at quit and nothing after, whatever stops then', () => {
    writer.start()
    running = ['a']
    writer.check()
    writer.quit()
    expect(saved).toEqual([record(['a'])])
    running = []
    writer.check()
    writer.quit()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS * 2)
    expect(saved).toHaveLength(1)
  })

  it('deletes the record when turned off and asked, writing nothing until on again', () => {
    writer.start()
    running = ['a']
    writer.check()
    mode = 'delete'
    writer.modeChanged()
    expect(removed).toBe(1)
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS * 2)
    writer.check()
    writer.quit()
    expect(saved).toEqual([])
  })

  it('writes again once turned back on', () => {
    writer.start()
    mode = 'delete'
    writer.modeChanged()
    mode = 'write'
    writer.modeChanged()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS)
    expect(saved).toEqual([record([])])
  })

  it('removes a left-over record when it starts in delete mode', () => {
    mode = 'delete'
    writer.start()
    expect(removed).toBe(1)
  })

  it('after Not now keeps the launch record until this run has something to offer (#84 D8)', () => {
    writer.start({ keepUntilContent: true })
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS)
    writer.quit()
    expect(saved).toEqual([])
  })

  it('after Not now writes once something runs, and every record after that', () => {
    writer.start({ keepUntilContent: true })
    running = ['a']
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS)
    expect(saved).toEqual([record(['a'])])
    running = []
    writer.check()
    vi.advanceTimersByTime(REOPEN_WRITE_DELAY_MS)
    expect(saved).toEqual([record(['a']), record([])])
  })
})
