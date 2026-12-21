/**
 * What the Agents panel shows, read on this machine from what the agents themselves keep: Claude
 * Code's account and plan (`~/.claude.json`, never its credentials), the limits its status line
 * was handed (`bikube-limits.json`, `agent-limits.ts`), its tokens today and over 7 days from
 * every project's transcripts, and Codex's limits from its newest session file. Node; main serves it.
 */
import { createReadStream, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { LIMITS_FILE, readSavedLimits } from './agent-limits'
import {
  claudePlan,
  DAY_MS,
  windowLabel,
  type AgentsOverview,
  type ClaudeOverview,
  type CodexOverview,
  type LimitWindow
} from './agents-overview-types'
import { isObject, parseLine, subagentFiles, usageEntry } from './claude-usage'

export interface OverviewOptions {
  home: string
  /** Bikube's data folder, holding `bikube-limits.json`. */
  userData: string
  now: number
  /** The local date (`YYYY-MM-DD`) of a time in ms. */
  localDate: (ms: number) => string
}

const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : null

/** The signed-in account in Claude Code's own file: who, which organization, which plan. */
export async function readClaudeAccount(home: string): Promise<ClaudeOverview['account']> {
  const file = await readJson(join(home, '.claude.json'))
  const account = isObject(file) ? file.oauthAccount : null
  if (!isObject(account)) return null
  return {
    name: text(account.displayName) ?? text(account.fullName),
    organization: text(account.organizationName),
    plan: claudePlan(account)
  }
}

const nextTurn = (): Promise<void> => new Promise((done) => setImmediate(done))

/** Each line of `path`, a turn of the event loop every 500 so PTY output keeps flowing. */
async function eachLine(path: string, onLine: (line: string) => void): Promise<void> {
  const lines = createInterface({
    input: createReadStream(path, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })
  let count = 0
  for await (const line of lines) {
    onLine(line)
    if (++count % 500 === 0) await nextTurn()
  }
}

type ClaudeTokens = Pick<
  ClaudeOverview,
  'tokensToday' | 'tokensWeek' | 'sessionsToday' | 'days' | 'models'
>

const NO_TOKENS: ClaudeTokens = {
  tokensToday: 0,
  tokensWeek: 0,
  sessionsToday: 0,
  days: [],
  models: []
}

/**
 * Tokens of today's and the last 7 days' entries and the sessions started today, over every
 * project's transcripts written in those days (a streamed entry counted once, as #50 counts).
 */
export async function readClaudeTokens(
  options: Pick<OverviewOptions, 'home' | 'now' | 'localDate'>
): Promise<ClaudeTokens> {
  const { home, now, localDate } = options
  const today = localDate(now)
  const week = new Set(Array.from({ length: 7 }, (_, back) => localDate(now - back * DAY_MS)))
  const projects = join(home, '.claude', 'projects')
  const keyed = new Map<string, Counted>()
  const unkeyed: Counted[] = []
  let sessionsToday = 0
  const read = async (file: string, session: boolean): Promise<void> => {
    let first: string | null = null
    await eachLine(file, (line) => {
      // Cheap skip: only an entry with usage or a timestamp matters.
      if (!line.includes('"timestamp"')) return
      const value = parseLine(line)
      if (!isObject(value) || typeof value.timestamp !== 'string') return
      const at = Date.parse(value.timestamp)
      if (!Number.isFinite(at)) return
      const date = localDate(at)
      if (first === null) first = date
      if (!week.has(date)) return
      const usage = usageEntry(value)
      if (!usage) return
      const { counts, model } = usage.entry
      const counted: Counted = {
        date,
        tokens: counts.input + counts.output + counts.cacheWrite + counts.cacheRead,
        model: model ?? 'Unknown model'
      }
      if (usage.key !== null) keyed.set(usage.key, counted)
      else unkeyed.push(counted)
    }).catch(() => {})
    if (session && first === today) sessionsToday++
  }
  for (const dir of await fs.readdir(projects).catch(() => [] as string[])) {
    for (const name of await fs.readdir(join(projects, dir)).catch(() => [] as string[])) {
      if (!name.endsWith('.jsonl')) continue
      const file = join(projects, dir, name)
      const info = await fs.stat(file).catch(() => null)
      if (!info?.isFile() || info.mtimeMs < now - 8 * DAY_MS) continue
      await read(file, !name.startsWith('agent-'))
      for (const sub of await subagentFiles(file).catch(() => [] as string[]))
        await read(sub, false)
      await nextTurn()
    }
  }
  const byDay = new Map([...week].map((date) => [date, 0]))
  const byModel = new Map<string, number>()
  for (const entry of [...keyed.values(), ...unkeyed]) {
    byDay.set(entry.date, (byDay.get(entry.date) ?? 0) + entry.tokens)
    byModel.set(entry.model, (byModel.get(entry.model) ?? 0) + entry.tokens)
  }
  const days = [...byDay.entries()]
    .map(([date, tokens]) => ({ date, tokens }))
    .sort((a, b) => a.date.localeCompare(b.date))
  return {
    tokensToday: byDay.get(today) ?? 0,
    tokensWeek: days.reduce((sum, day) => sum + day.tokens, 0),
    sessionsToday,
    days,
    models: [...byModel.entries()]
      .map(([model, tokens]) => ({ model, tokens }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 5)
  }
}

interface Counted {
  date: string
  tokens: number
  model: string
}

/** One of Codex's rate limit windows (`primary`, `secondary`). */
function codexWindow(raw: unknown, at: number): LimitWindow | null {
  if (!isObject(raw) || typeof raw.used_percent !== 'number') return null
  const minutes = typeof raw.window_minutes === 'number' ? raw.window_minutes : null
  const windowMs = minutes && minutes > 0 ? minutes * 60_000 : null
  const resetsAt =
    typeof raw.resets_at === 'number'
      ? raw.resets_at * 1000
      : typeof raw.resets_in_seconds === 'number'
        ? at + raw.resets_in_seconds * 1000
        : null
  return {
    label: windowMs ? windowLabel(windowMs) : 'Limit',
    used: Math.max(0, Math.min(100, raw.used_percent)),
    resetsAt,
    windowMs
  }
}

/** The `rate_limits` object anywhere in a Codex session entry. */
function findRateLimits(value: unknown, depth = 0): Record<string, unknown> | null {
  if (!isObject(value) || depth > 4) return null
  if (isObject(value.rate_limits)) return value.rate_limits
  for (const inner of Object.values(value)) {
    const found = findRateLimits(inner, depth + 1)
    if (found) return found
  }
  return null
}

/** The newest file under Codex's `sessions/<year>/<month>/<day>/`. */
async function newestCodexSession(home: string): Promise<string | null> {
  let dir = join(home, '.codex', 'sessions')
  for (let level = 0; level < 3; level++) {
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => /^\d+$/.test(n))
    if (names.length === 0) return null
    dir = join(dir, names.sort().at(-1) as string)
  }
  const files = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) =>
    n.endsWith('.jsonl')
  )
  return files.length > 0 ? join(dir, files.sort().at(-1) as string) : null
}

/**
 * Codex's limits as its newest session last recorded them (the last `rate_limits` in the file's
 * final megabyte); windows that reset since are dropped.
 */
export async function readCodexLimits(home: string, now: number): Promise<CodexOverview> {
  const none: CodexOverview = { plan: null, limits: [], limitsAt: null }
  const file = await newestCodexSession(home)
  if (!file) return none
  try {
    const info = await fs.stat(file)
    const handle = await fs.open(file, 'r')
    const size = Math.min(info.size, 1024 * 1024)
    const buffer = Buffer.alloc(size)
    await handle.read(buffer, 0, size, info.size - size)
    await handle.close()
    const lines = buffer.toString('utf8').split('\n').reverse()
    for (const line of lines) {
      if (!line.includes('"rate_limits"')) continue
      const entry = parseLine(line)
      const limits = findRateLimits(entry)
      if (!limits) continue
      const stamp =
        isObject(entry) && typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
      const at = Number.isFinite(stamp) ? stamp : info.mtimeMs
      return {
        plan: text(limits.plan_type),
        limits: [codexWindow(limits.primary, at), codexWindow(limits.secondary, at)]
          .filter((w): w is LimitWindow => w !== null)
          .filter((w) => w.resetsAt === null || w.resetsAt > now),
        limitsAt: at
      }
    }
  } catch {
    // Unreadable: nothing known.
  }
  return none
}

/** Everything the panel shows; each part read on its own, so one failing leaves the rest. */
export async function readAgentsOverview(options: OverviewOptions): Promise<AgentsOverview> {
  const { home, userData, now } = options
  const [account, saved, tokens, codex] = await Promise.all([
    readClaudeAccount(home).catch(() => null),
    readJson(join(userData, LIMITS_FILE)),
    readClaudeTokens(options).catch(() => NO_TOKENS),
    readCodexLimits(home, now)
  ])
  const limits = readSavedLimits(saved, now)
  return {
    claude: { account, limits: limits?.windows ?? [], limitsAt: limits?.at ?? null, ...tokens },
    codex,
    at: now
  }
}
