import { describe, expect, it } from 'vitest'
import { STALE_WORKING_MS, StaleWorking } from './stale-working'

interface Setup {
  stale: StaleWorking
  asked: string[]
  cleared: string[]
  tick(ms: number): void
  setEnded(v: boolean): void
  holdAnswers(): void
  answer(): void
}

function setup(sessions: Record<string, string> = { a: 's-a' }): Setup {
  let now = 0
  const asked: string[] = []
  const cleared: string[] = []
  let ended = true
  let answer: (() => void) | null = null
  let hold = false
  const stale = new StaleWorking({
    now: () => now,
    sessionOf: (id) => sessions[id],
    turnEnded: (sessionId) => {
      asked.push(sessionId)
      if (!hold) return Promise.resolve(ended)
      return new Promise((resolve) => (answer = () => resolve(ended)))
    },
    clear: (id) => cleared.push(id)
  })
  return {
    stale,
    asked,
    cleared,
    tick: (ms) => {
      now += ms
    },
    setEnded: (v) => {
      ended = v
    },
    holdAnswers: () => {
      hold = true
    },
    answer: () => answer?.()
  }
}

describe('StaleWorking', () => {
  it('checks a terminal working for 10 s and clears it once its turn is over', async () => {
    const t = setup()
    t.stale.activity('a', 'working')
    t.tick(STALE_WORKING_MS - 1)
    await t.stale.check()
    expect(t.asked).toEqual([])
    t.tick(1)
    await t.stale.check()
    expect(t.asked).toEqual(['s-a'])
    expect(t.cleared).toEqual(['a'])
    // Cleared once: not asked again.
    t.tick(STALE_WORKING_MS)
    await t.stale.check()
    expect(t.asked).toEqual(['s-a'])
  })

  it('leaves a turn still going, and asks again next round', async () => {
    const t = setup()
    t.setEnded(false)
    t.stale.activity('a', 'working')
    t.tick(STALE_WORKING_MS)
    await t.stale.check()
    await t.stale.check()
    expect(t.asked).toEqual(['s-a', 's-a'])
    expect(t.cleared).toEqual([])
  })

  it('forgets a terminal whose activity changed, and asks nothing without a session', async () => {
    const t = setup()
    t.stale.activity('a', 'working')
    t.stale.activity('b', 'working')
    t.stale.activity('a', 'waiting')
    t.tick(STALE_WORKING_MS)
    await t.stale.check()
    expect(t.asked).toEqual([])
  })

  it('keeps a working set again while the read ran', async () => {
    const t = setup()
    t.holdAnswers()
    t.stale.activity('a', 'working')
    t.tick(STALE_WORKING_MS)
    const round = t.stale.check()
    t.stale.activity('a', null)
    t.stale.activity('a', 'working')
    t.answer()
    await round
    expect(t.cleared).toEqual([])
  })

  it('restarts the wait at a repeated working set (a new prompt after an interrupt)', async () => {
    const t = setup()
    t.stale.activity('a', 'working')
    t.tick(STALE_WORKING_MS)
    // The new prompt's hook: working again, no change for onActivity.
    t.stale.set('a', 'working')
    await t.stale.check()
    expect(t.asked).toEqual([])
    t.tick(STALE_WORKING_MS)
    await t.stale.check()
    expect(t.cleared).toEqual(['a'])
  })

  it('keeps working when a set arrives while the transcript is read', async () => {
    const t = setup()
    t.holdAnswers()
    t.stale.activity('a', 'working')
    t.tick(STALE_WORKING_MS)
    const round = t.stale.check()
    t.stale.set('a', 'working')
    t.answer()
    await round
    expect(t.asked).toEqual(['s-a'])
    expect(t.cleared).toEqual([])
  })
})
