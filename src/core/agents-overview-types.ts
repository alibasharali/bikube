/**
 * What the Agents panel shows of each coding agent's account, as main reads it: its plan, its
 * usage limits and how much it was used. Node-free: the renderer shows it. No cost anywhere.
 */

/** One usage limit window: how much of it is used and when it resets. */
export interface LimitWindow {
  /** `5-hour`, `Weekly`, or the window's length in words. */
  label: string
  /** 0 to 100. */
  used: number
  /** When it resets, ms; null when unknown. */
  resetsAt: number | null
  /** The window's length in ms, for how far through it the time is; null when unknown. */
  windowMs: number | null
}

export interface ClaudeOverview {
  /** The signed-in account, from Claude Code's own `~/.claude.json`; null when signed out. */
  account: { name: string | null; organization: string | null; plan: string | null } | null
  /** The limits Claude Code last reported to a session in Bikube; windows that reset are dropped. */
  limits: LimitWindow[]
  /** When they were reported, ms; null for never. */
  limitsAt: number | null
  /** Tokens of today's and the last 7 days' entries, in every project on this machine. */
  tokensToday: number
  tokensWeek: number
  /** Sessions started today. */
  sessionsToday: number
  /** The last 7 days' tokens by local date, oldest first, today last. */
  days: { date: string; tokens: number }[]
  /** The 7 days' tokens by model, most first, at most 5. */
  models: { model: string; tokens: number }[]
}

export interface CodexOverview {
  plan: string | null
  /** The limits in Codex's newest session file. */
  limits: LimitWindow[]
  limitsAt: number | null
}

export interface AgentsOverview {
  claude: ClaudeOverview
  codex: CodexOverview
  /** When this was read, ms. */
  at: number
}

export const HOUR_MS = 60 * 60 * 1000
export const DAY_MS = 24 * HOUR_MS

/** How long until `at`, in the panel's words: `3d 4h`, `2h 10m`, `12m`, `now`. */
export function formatUntilReset(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** A token count in short: `812`, `23.8K`, `23.8M`, `1.2B`. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens))
  for (const [unit, size] of [
    ['B', 1e9],
    ['M', 1e6],
    ['K', 1e3]
  ] as const) {
    if (tokens >= size) {
      const value = tokens / size
      return `${value >= 100 ? Math.round(value) : value.toFixed(1)}${unit}`
    }
  }
  return String(tokens)
}

/** How far through its window the time is, 0 to 1; null when the window or its reset is unknown. */
export function windowElapsed(limit: LimitWindow, now: number): number | null {
  if (limit.resetsAt === null || limit.windowMs === null || limit.windowMs <= 0) return null
  return Math.max(0, Math.min(1, 1 - (limit.resetsAt - now) / limit.windowMs))
}

/** A window's label from its length: 5 hours and a week by name, else in hours or days. */
export function windowLabel(windowMs: number): string {
  if (windowMs === 5 * HOUR_MS) return '5-hour'
  if (windowMs === 7 * DAY_MS) return 'Weekly'
  if (windowMs % DAY_MS === 0) return `${windowMs / DAY_MS}-day`
  return `${Math.round(windowMs / HOUR_MS)}-hour`
}

const TIERS: [RegExp, string][] = [
  [/max_20x/, 'Max 20x'],
  [/max_5x/, 'Max 5x'],
  [/max/, 'Max'],
  [/pro/, 'Pro'],
  [/ultra/, 'Ultra']
]

/** The plan in words from Claude Code's account fields: `Team · Max 5x`, `Max 20x`, `Pro`. */
export function claudePlan(account: {
  organizationType?: unknown
  userRateLimitTier?: unknown
  organizationRateLimitTier?: unknown
}): string | null {
  const type = typeof account.organizationType === 'string' ? account.organizationType : ''
  const org = /team/.test(type) ? 'Team' : /enterprise/.test(type) ? 'Enterprise' : null
  const tier = [account.userRateLimitTier, account.organizationRateLimitTier]
    .filter((t): t is string => typeof t === 'string')
    .map((t) => TIERS.find(([pattern]) => pattern.test(t))?.[1])
    .find((label) => label !== undefined)
  const own = tier ?? TIERS.find(([pattern]) => pattern.test(type))?.[1] ?? null
  return [org, own].filter(Boolean).join(' · ') || null
}
