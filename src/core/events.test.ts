import { describe, expect, it } from 'vitest'
import {
  checkEvent,
  cleanSummary,
  dueEvents,
  eventRunId,
  eventStartLine,
  EVENT_FIRST_PROMPT,
  formatAgo,
  formatDuration,
  formatEventsListing,
  formatUntil,
  isEventRunId,
  missedEvents,
  MAX_EVENT_RUNS,
  validateEventsFile,
  withRun,
  type EventInput,
  type WorkspaceEvent
} from './events'

const ID = '11111111-2222-4333-8444-555555555555'
const input: EventInput = {
  name: 'Nightly review',
  prompt: 'Review the open pull requests.',
  schedule: '0 9 * * *',
  agent: 'claude',
  enabled: true,
  skipPermissions: false
}
const event = (patch: Partial<WorkspaceEvent> = {}): WorkspaceEvent => ({
  id: ID,
  name: 'Nightly review',
  prompt: 'Review the open pull requests.',
  schedule: '0 9 * * *',
  agent: 'claude',
  enabled: true,
  createdAt: 1,
  runs: [],
  ...patch
})
const at = (h: number, mi = 0): number => new Date(2026, 2, 10, h, mi).getTime()

describe('checkEvent', () => {
  it('trims the name and schedule and keeps the prompt', () => {
    const checked = checkEvent(
      { ...input, name: '  Nightly   review ', schedule: ' 0  9 * * * ' },
      []
    )
    expect(checked).toEqual({ ok: true, value: { ...input, catchUp: false } })
  })

  it('refuses a missing or taken name, a bad schedule and an empty prompt, naming the field', () => {
    expect(checkEvent({ ...input, name: ' ' }, [])).toMatchObject({ ok: false, field: 'name' })
    expect(checkEvent(input, ['nightly REVIEW'])).toEqual({
      ok: false,
      field: 'name',
      message: 'An event with this name already exists'
    })
    expect(checkEvent({ ...input, schedule: '61 * * * *' }, [])).toMatchObject({
      ok: false,
      field: 'schedule'
    })
    expect(checkEvent({ ...input, prompt: ' \n' }, [])).toMatchObject({
      ok: false,
      field: 'prompt'
    })
  })

  it('skips permissions for Claude Code only', () => {
    const claude = checkEvent({ ...input, skipPermissions: true }, [])
    expect(claude.ok && claude.value.skipPermissions).toBe(true)
    const codex = checkEvent({ ...input, agent: 'codex', skipPermissions: true }, [])
    expect(codex.ok && codex.value.skipPermissions).toBe(false)
  })
})

describe('validateEventsFile', () => {
  it('keeps valid events and drops anything malformed', () => {
    const run = { startedAt: 1, endedAt: 2, outcome: 'done', summary: 'ok\u0007 fine' }
    const file = validateEventsFile({
      version: 1,
      workspaces: {
        w1: [
          { ...event(), runs: [run, { outcome: 'nope' }], skipPermissions: true },
          { ...event(), id: 'not-an-id' },
          { ...event(), id: ID },
          { ...event({ id: '21111111-2222-4333-8444-555555555555' }), name: 'nightly review' },
          { ...event({ id: '31111111-2222-4333-8444-555555555555' }), name: 'Other', agent: 'vim' }
        ],
        w2: 'nope',
        w3: []
      }
    })
    expect(file).toEqual({
      version: 1,
      workspaces: {
        w1: [
          {
            ...event(),
            skipPermissions: true,
            runs: [{ startedAt: 1, endedAt: 2, outcome: 'done', summary: 'ok fine' }]
          }
        ]
      }
    })
  })

  it('keeps when the schedule was last followed, and an event’s catch-up', () => {
    const file = validateEventsFile({
      version: 1,
      lastSeen: 42,
      workspaces: { w1: [{ ...event(), catchUp: true }] }
    })
    expect(file).toEqual({
      version: 1,
      lastSeen: 42,
      workspaces: { w1: [{ ...event(), catchUp: true }] }
    })
    expect(validateEventsFile({ version: 1, lastSeen: 'x', workspaces: {} })).toEqual({
      version: 1,
      workspaces: {}
    })
  })

  it('reads anything that is no events file as empty', () => {
    for (const raw of [undefined, null, 'x', { version: 2, workspaces: {} }, { version: 1 }]) {
      expect(validateEventsFile(raw)).toEqual({ version: 1, workspaces: {} })
    }
  })
})

describe('runs', () => {
  it('keeps the newest runs first, at most the limit', () => {
    let e = event()
    for (let i = 0; i < MAX_EVENT_RUNS + 3; i++) {
      e = withRun(e, { startedAt: i, endedAt: i + 1, outcome: 'done' })
    }
    expect(e.runs).toHaveLength(MAX_EVENT_RUNS)
    expect(e.runs[0].startedAt).toBe(MAX_EVENT_RUNS + 2)
  })

  it('cleans a summary to one line and cuts a long one', () => {
    expect(cleanSummary('  two\nlines\u001b[31m here ')).toBe('two lines [31m here')
    expect(Array.from(cleanSummary('x'.repeat(500)))).toHaveLength(300)
  })

  it('names a run terminal by its prefix', () => {
    expect(eventRunId('abc')).toBe('event:abc')
    expect(isEventRunId('event:abc')).toBe(true)
    expect(isEventRunId('orchestrator:abc')).toBe(false)
  })
})

describe('eventStartLine', () => {
  it('starts Claude Code fresh with Bikube’s hooks and the first prompt', () => {
    expect(eventStartLine(event(), ID)).toBe(
      `claude --settings "$BIKUBE_CLAUDE_SETTINGS" --session-id ${ID} '${EVENT_FIRST_PROMPT}'`
    )
    expect(eventStartLine(event({ skipPermissions: true }), ID)).toContain(
      `--session-id ${ID} --dangerously-skip-permissions '`
    )
    expect(eventStartLine(event(), 'x; rm -rf /')).toBeNull()
  })

  it('passes a preset its prompt with its own option', () => {
    expect(eventStartLine(event({ agent: 'codex' }), ID)).toBe(`codex '${EVENT_FIRST_PROMPT}'`)
    expect(eventStartLine(event({ agent: 'gemini' }), ID)).toBe(`gemini -i '${EVENT_FIRST_PROMPT}'`)
  })

  it('has a first prompt any shell reads the same single-quoted', () => {
    expect(EVENT_FIRST_PROMPT).not.toMatch(/['\\$]/)
  })
})

describe('dueEvents', () => {
  const daily = event()
  it('gives an event whose time came since the last look, once', () => {
    expect(dueEvents([daily], at(8, 59), at(9, 0))).toEqual([daily])
    expect(dueEvents([daily], at(9, 0), at(9, 1))).toEqual([])
    expect(dueEvents([daily], at(8), at(8, 59))).toEqual([])
  })

  it('runs once after a long sleep, and never while off', () => {
    const minutely = event({ schedule: '* * * * *' })
    expect(dueEvents([minutely], at(1), at(9))).toEqual([minutely])
    expect(dueEvents([event({ enabled: false })], at(8, 59), at(9, 0))).toEqual([])
  })
})

describe('missedEvents', () => {
  const daily = event({ catchUp: true, createdAt: at(1) })
  it('gives a catch-up event whose time passed while Bikube was closed', () => {
    expect(missedEvents([daily], at(8), at(10))).toEqual([daily])
    // Closed and opened again before its time, or after it already ran.
    expect(missedEvents([daily], at(7), at(8))).toEqual([])
    expect(missedEvents([daily], at(9, 30), at(10))).toEqual([])
  })

  it('never for an event that is off or not set to catch up', () => {
    expect(missedEvents([event({ createdAt: at(1) })], at(8), at(10))).toEqual([])
    expect(missedEvents([{ ...daily, enabled: false }], at(8), at(10))).toEqual([])
  })

  it('counts from the last run when that is later, and from its creation with no last look', () => {
    const ran = {
      ...daily,
      runs: [{ startedAt: at(9), endedAt: at(9, 1), outcome: 'done' as const }]
    }
    expect(missedEvents([ran], at(8), at(10))).toEqual([])
    expect(missedEvents([daily], undefined, at(10))).toEqual([daily])
    expect(missedEvents([{ ...daily, createdAt: at(9, 30) }], undefined, at(10))).toEqual([])
  })
})

describe('formatting', () => {
  it('prints durations and distances in time', () => {
    expect([42_000, 185_000, 3_720_000].map(formatDuration)).toEqual(['42s', '3m 5s', '1h 2m'])
    expect(formatUntil(at(9, 4), at(9))).toBe('in 4m')
    expect(formatUntil(at(9, 0), at(9))).toBe('in under a minute')
    expect(formatUntil(at(12), at(9))).toBe('in 3h')
    expect(formatAgo(at(9), at(9, 0))).toBe('just now')
    expect(formatAgo(at(9), at(9, 7))).toBe('7m ago')
    expect(formatAgo(at(9), at(11))).toBe('2h ago')
  })

  it('lists events as text and JSON', () => {
    const ran = event({ runs: [{ startedAt: 1, endedAt: 2, outcome: 'failed', summary: 'no gh' }] })
    const off = event({ id: 'b', name: 'Other', enabled: false })
    const text = formatEventsListing([ran, off], (id) => id === 'b', at(8), 'text')
    expect(text).toBe(
      `${ID}  Nightly review  [0 9 * * *]  on  last failed: no gh\n` +
        'b  Other  [0 9 * * *]  running  never ran\n'
    )
    expect(formatEventsListing([], () => false, at(8), 'text')).toBe('No events.\n')
    const json = JSON.parse(formatEventsListing([ran], () => false, at(8), 'json'))
    expect(json[0]).toMatchObject({
      id: ID,
      name: 'Nightly review',
      enabled: true,
      running: false,
      nextRun: new Date(at(9)).toISOString(),
      lastRun: { outcome: 'failed', summary: 'no gh' }
    })
  })
})
