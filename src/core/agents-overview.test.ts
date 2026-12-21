import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LIMITS_FILE,
  runStatusLine,
  saveLimits,
  statusLineLimits,
  userStatusLine
} from './agent-limits'
import { readAgentsOverview, readCodexLimits } from './agents-overview'
import {
  claudePlan,
  DAY_MS,
  formatTokens,
  formatUntilReset,
  HOUR_MS,
  windowElapsed,
  windowLabel
} from './agents-overview-types'

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)
const localDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

let root: string
let home: string
let data: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bikube-agents-'))
  home = join(root, 'home')
  data = join(root, 'data')
  mkdirSync(join(home, '.claude'), { recursive: true })
  mkdirSync(join(data, 'board'), { recursive: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const input = (limits: object, cwd = '/nowhere'): string =>
  JSON.stringify({ session_id: 's', cwd, workspace: { project_dir: cwd }, rate_limits: limits })

describe('status line limits', () => {
  it("reads Claude Code's windows, epoch seconds and all", () => {
    expect(
      statusLineLimits({
        rate_limits: {
          five_hour: { used_percentage: 42.5, resets_at: NOW / 1000 + 3600 },
          seven_day: { used_percentage: 130 }
        }
      })
    ).toEqual([
      { label: '5-hour', used: 42.5, resetsAt: NOW + HOUR_MS, windowMs: 5 * HOUR_MS },
      { label: 'Weekly', used: 100, resetsAt: null, windowMs: 7 * DAY_MS }
    ])
    expect(statusLineLimits({ model: {} })).toEqual([])
    expect(statusLineLimits(null)).toEqual([])
  })

  it('keeps a window the next report lacks until it resets', async () => {
    const file = join(data, LIMITS_FILE)
    const five = { label: '5-hour', used: 10, resetsAt: NOW + HOUR_MS, windowMs: 5 * HOUR_MS }
    const week = { label: 'Weekly', used: 60, resetsAt: NOW + DAY_MS, windowMs: 7 * DAY_MS }
    await saveLimits(file, [five, week], NOW)
    await saveLimits(file, [{ ...five, used: 20 }], NOW + 1000)
    const read = async (now: number): Promise<unknown> =>
      (await readAgentsOverview({ home, userData: data, now, localDate })).claude.limits
    expect(await read(NOW + 2000)).toEqual([{ ...five, used: 20 }, week])
    // Past the 5-hour reset only the week is left; nothing to save changes nothing.
    expect(await read(NOW + 2 * HOUR_MS)).toEqual([week])
    await saveLimits(file, [], NOW + 3000)
    expect(JSON.parse(readFileSync(file, 'utf8')).claude.at).toBe(NOW + 1000)
  })

  it("saves the limits beside Bikube's data and prints the user's own status line", async () => {
    const project = join(root, 'proj')
    mkdirSync(join(project, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'printf "user:"; cat | wc -c' } })
    )
    const env = { BIKUBE_SOCKET: join(data, 'board', 'board.sock'), HOME: home }
    let out = ''
    const text = input({ five_hour: { used_percentage: 7, resets_at: NOW / 1000 + 60 } }, project)
    expect(await runStatusLine(text, env, (t) => (out += t), NOW)).toBe(0)
    expect(out.replace(/\s+/g, '')).toBe(`user:${text.length}`)
    expect(JSON.parse(readFileSync(join(data, LIMITS_FILE), 'utf8')).claude.windows[0].used).toBe(7)

    // The project's own status line wins; Bikube's is never run from itself.
    writeFileSync(
      join(project, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { command: 'echo project' } })
    )
    expect(await userStatusLine(project, home)).toBe('echo project')
    writeFileSync(
      join(project, '.claude', 'settings.local.json'),
      JSON.stringify({ statusLine: { command: '"$BIKUBE_BIN/board" statusline' } })
    )
    expect(await userStatusLine(project, home)).toBeNull()
    // Nothing to run and nothing readable prints nothing, and never fails.
    out = ''
    expect(await runStatusLine('not json', { HOME: join(root, 'none') }, (t) => (out += t))).toBe(0)
    expect(out).toBe('')
  })
})

describe('readAgentsOverview', () => {
  const entry = (id: string, at: string, tokens: number): string =>
    `${JSON.stringify({
      type: 'assistant',
      timestamp: at,
      requestId: id,
      message: { id, model: 'm', usage: { input_tokens: tokens, output_tokens: 0 } }
    })}\n`

  it("reads the account's plan and the tokens of today and of 7 days, in every project", async () => {
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({
        oauthAccount: {
          displayName: 'Ali',
          emailAddress: 'never-shown@example.com',
          organizationName: 'Acme',
          organizationType: 'claude_team',
          userRateLimitTier: 'default_claude_max_5x'
        }
      })
    )
    const a = join(home, '.claude', 'projects', '-a')
    const b = join(home, '.claude', 'projects', '-b')
    mkdirSync(join(a, 's1', 'subagents'), { recursive: true })
    mkdirSync(b, { recursive: true })
    writeFileSync(
      join(a, 's1.jsonl'),
      // A streamed entry twice: counted once, by its last copy.
      entry('m1', '2026-12-20T09:00:00Z', 100) +
        entry('m1', '2026-12-20T09:00:01Z', 150) +
        entry('m2', '2026-12-18T09:00:00Z', 1000)
    )
    writeFileSync(
      join(a, 's1', 'subagents', 'agent-x.jsonl'),
      entry('m3', '2026-12-20T10:00:00Z', 50)
    )
    writeFileSync(
      join(b, 's2.jsonl'),
      entry('m4', '2026-12-19T23:00:00Z', 5000) + entry('m5', '2026-12-01T10:00:00Z', 9999)
    )
    const overview = await readAgentsOverview({ home, userData: data, now: NOW, localDate })
    expect(overview.claude).toEqual({
      account: { name: 'Ali', organization: 'Acme', plan: 'Team · Max 5x' },
      limits: [],
      limitsAt: null,
      tokensToday: 200,
      tokensWeek: 6200,
      sessionsToday: 1,
      days: [
        { date: '2026-12-14', tokens: 0 },
        { date: '2026-12-15', tokens: 0 },
        { date: '2026-12-16', tokens: 0 },
        { date: '2026-12-17', tokens: 0 },
        { date: '2026-12-18', tokens: 1000 },
        { date: '2026-12-19', tokens: 5000 },
        { date: '2026-12-20', tokens: 200 }
      ],
      models: [{ model: 'm', tokens: 6200 }]
    })
    expect(JSON.stringify(overview)).not.toContain('never-shown')
    expect(overview.codex).toEqual({ plan: null, limits: [], limitsAt: null })
  })

  it('reads nothing for a signed-out, empty home', async () => {
    const overview = await readAgentsOverview({
      home: join(root, 'none'),
      userData: data,
      now: NOW,
      localDate
    })
    expect(overview.claude).toMatchObject({ account: null, tokensToday: 0, tokensWeek: 0 })
  })

  it("reads Codex's limits from its newest session file", async () => {
    const day = join(home, '.codex', 'sessions', '2026', '12', '20')
    mkdirSync(day, { recursive: true })
    mkdirSync(join(home, '.codex', 'sessions', '2026', '11', '02'), { recursive: true })
    writeFileSync(join(home, '.codex', 'sessions', '2026', '11', '02', 'rollout-old.jsonl'), '{}\n')
    writeFileSync(
      join(day, 'rollout-a.jsonl'),
      [
        JSON.stringify({
          timestamp: '2026-12-20T10:00:00Z',
          payload: { type: 'token_count', rate_limits: { primary: { used_percent: 1 } } }
        }),
        JSON.stringify({
          timestamp: '2026-12-20T11:00:00Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            rate_limits: {
              plan_type: 'plus',
              primary: { used_percent: 35.5, window_minutes: 300, resets_in_seconds: 7200 },
              secondary: { used_percent: 80, window_minutes: 10080, resets_at: NOW / 1000 + 86400 }
            }
          }
        }),
        ''
      ].join('\n')
    )
    const at = Date.parse('2026-12-20T11:00:00Z')
    expect(await readCodexLimits(home, NOW)).toEqual({
      plan: 'plus',
      limits: [
        { label: '5-hour', used: 35.5, resetsAt: at + 2 * HOUR_MS, windowMs: 5 * HOUR_MS },
        { label: 'Weekly', used: 80, resetsAt: NOW + DAY_MS, windowMs: 7 * DAY_MS }
      ],
      limitsAt: at
    })
    // Past the 5-hour reset it is dropped.
    expect((await readCodexLimits(home, NOW + 3 * HOUR_MS)).limits.map((l) => l.label)).toEqual([
      'Weekly'
    ])
  })
})

describe("the panel's words", () => {
  it('names plans, windows, tokens and time to a reset', () => {
    expect(
      claudePlan({ organizationType: 'claude_max', userRateLimitTier: 'default_claude_max_20x' })
    ).toBe('Max 20x')
    expect(claudePlan({ organizationType: 'claude_enterprise' })).toBe('Enterprise')
    expect(claudePlan({ userRateLimitTier: 'default_claude_pro' })).toBe('Pro')
    expect(claudePlan({})).toBeNull()
    expect([5 * HOUR_MS, 7 * DAY_MS, 30 * DAY_MS, 3 * HOUR_MS].map(windowLabel)).toEqual([
      '5-hour',
      'Weekly',
      '30-day',
      '3-hour'
    ])
    expect([812, 23_800, 23_800_000, 1_200_000_000, 456_000_000].map(formatTokens)).toEqual([
      '812',
      '23.8K',
      '23.8M',
      '1.2B',
      '456M'
    ])
    expect(
      [30_000, 12 * 60_000, 2 * HOUR_MS + 10 * 60_000, 3 * DAY_MS + 4 * HOUR_MS].map((ms) =>
        formatUntilReset(NOW + ms, NOW)
      )
    ).toEqual(['1m', '12m', '2h 10m', '3d 4h'])
    expect(formatUntilReset(NOW - 5, NOW)).toBe('now')
    const limit = { label: 'Weekly', used: 10, resetsAt: NOW + DAY_MS, windowMs: 4 * DAY_MS }
    expect(windowElapsed(limit, NOW)).toBe(0.75)
    expect(windowElapsed({ ...limit, resetsAt: null }, NOW)).toBeNull()
  })
})
