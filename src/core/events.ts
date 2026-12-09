/**
 * Scheduled events: a workspace's agent runs on a cron schedule. Each run is a temporary terminal
 * started in the background (its id `event:<uuid>`), running the event's agent with the event's
 * prompt, and ends when the agent reports it done, its turn ends, it is stopped or it times out.
 * Events are this machine's: kept in `<userData>/bikube-events.json`, never in the state or sync
 * file. Plain TS: the renderer schedules, main only keeps the file.
 */
import { AGENT_KINDS, AGENT_PRESETS, type AgentKind } from './agent-presets'
import { nextRun, parseCron } from './cron'

export const EVENTS_FILE = 'bikube-events.json'

export const MAX_EVENT_NAME_LENGTH = 60
export const MAX_EVENT_PROMPT_LENGTH = 20_000
export const MAX_EVENTS_PER_WORKSPACE = 50
/** The runs kept per event, newest first. */
export const MAX_EVENT_RUNS = 10
export const MAX_RUN_SUMMARY_LENGTH = 300
/** How often the schedule is looked at, in ms. */
export const EVENTS_TICK_MS = 10_000
/** A run still going after this long is stopped. */
export const EVENT_TIMEOUT_MS = 60 * 60 * 1000

export type EventAgent = 'claude' | AgentKind

export const EVENT_AGENTS: readonly EventAgent[] = ['claude', ...AGENT_KINDS]

const isEventAgent = (value: unknown): value is EventAgent =>
  typeof value === 'string' && (EVENT_AGENTS as readonly string[]).includes(value)

/**
 * How a run ended: `done` and `failed` as the agent reported (a turn that ends unreported is
 * done), `stopped` when its terminal ended first, `timeout` at `EVENT_TIMEOUT_MS`.
 */
export type RunOutcome = 'done' | 'failed' | 'stopped' | 'timeout'

const OUTCOMES: readonly RunOutcome[] = ['done', 'failed', 'stopped', 'timeout']

export interface EventRun {
  startedAt: number
  endedAt: number
  outcome: RunOutcome
  /** The agent's one-line result, or why it failed; absent for none. */
  summary?: string
}

export interface WorkspaceEvent {
  id: string
  /** Trimmed, never empty, unique in its workspace in any case. */
  name: string
  /** What the agent is told to do each run. */
  prompt: string
  /** A five-field cron expression, local time. */
  schedule: string
  agent: EventAgent
  enabled: boolean
  /** Claude Code only: runs with `--dangerously-skip-permissions`. Absent when off. */
  skipPermissions?: true
  /**
   * Run once at launch when a scheduled run was missed while Bikube was closed. Absent when off.
   */
  catchUp?: true
  createdAt: number
  /** Its last runs, newest first, at most `MAX_EVENT_RUNS`. */
  runs: EventRun[]
}

export interface EventsFile {
  version: 1
  /**
   * When the schedule was last followed here, in ms: written with every save and at quit, so a
   * launch knows since when runs may have been missed. Absent in a file from before it.
   */
  lastSeen?: number
  /** Each workspace's events by workspace id, in list order. */
  workspaces: Record<string, WorkspaceEvent[]>
}

export const EMPTY_EVENTS: EventsFile = { version: 1, workspaces: {} }

export interface EventInput {
  name: string
  prompt: string
  schedule: string
  agent: EventAgent
  enabled: boolean
  skipPermissions: boolean
  /** Missing is off. */
  catchUp?: boolean
}

export type EventField = 'name' | 'prompt' | 'schedule'
export type EventCheck =
  { ok: true; value: EventInput } | { ok: false; field: EventField; message: string }

/** `input` trimmed and checked against the workspace's other events (`others`' names). */
export function checkEvent(input: EventInput, others: readonly string[]): EventCheck {
  const name = input.name.replace(/\s+/g, ' ').trim()
  if (!name) return { ok: false, field: 'name', message: 'Name is required' }
  if (name.length > MAX_EVENT_NAME_LENGTH) {
    return { ok: false, field: 'name', message: 'Name is too long' }
  }
  if (others.some((other) => other.toLowerCase() === name.toLowerCase())) {
    return { ok: false, field: 'name', message: 'An event with this name already exists' }
  }
  const schedule = input.schedule.trim().replace(/\s+/g, ' ')
  const cron = parseCron(schedule)
  if (!cron.ok) return { ok: false, field: 'schedule', message: cron.error }
  const prompt = input.prompt.trimEnd()
  if (!prompt.trim()) return { ok: false, field: 'prompt', message: 'A prompt is required' }
  if (prompt.length > MAX_EVENT_PROMPT_LENGTH) {
    return { ok: false, field: 'prompt', message: 'The prompt is too long' }
  }
  return {
    ok: true,
    value: {
      name,
      prompt,
      schedule,
      agent: input.agent,
      enabled: input.enabled,
      skipPermissions: input.agent === 'claude' && input.skipPermissions,
      catchUp: input.catchUp === true
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function readRun(raw: unknown): EventRun | null {
  if (!isRecord(raw) || !isTime(raw.startedAt) || !isTime(raw.endedAt)) return null
  if (!OUTCOMES.includes(raw.outcome as RunOutcome)) return null
  const summary = typeof raw.summary === 'string' ? cleanSummary(raw.summary) : ''
  return {
    startedAt: raw.startedAt,
    endedAt: raw.endedAt,
    outcome: raw.outcome as RunOutcome,
    ...(summary && { summary })
  }
}

function readEvent(raw: unknown, names: string[]): WorkspaceEvent | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ID.test(raw.id)) return null
  if (typeof raw.name !== 'string' || typeof raw.prompt !== 'string') return null
  if (typeof raw.schedule !== 'string' || !isEventAgent(raw.agent)) return null
  const checked = checkEvent(
    {
      name: raw.name,
      prompt: raw.prompt,
      schedule: raw.schedule,
      agent: raw.agent,
      enabled: raw.enabled === true,
      skipPermissions: raw.skipPermissions === true,
      catchUp: raw.catchUp === true
    },
    names
  )
  if (!checked.ok) return null
  const runs = (Array.isArray(raw.runs) ? raw.runs : [])
    .map(readRun)
    .filter((run): run is EventRun => run !== null)
    .slice(0, MAX_EVENT_RUNS)
  const { skipPermissions, catchUp, ...rest } = checked.value
  return {
    id: raw.id.toLowerCase(),
    ...rest,
    ...(skipPermissions && { skipPermissions: true as const }),
    ...(catchUp && { catchUp: true as const }),
    createdAt: isTime(raw.createdAt) ? raw.createdAt : 0,
    runs
  }
}

/** The file's events, each checked and anything malformed dropped; empty for no file's worth. */
export function validateEventsFile(raw: unknown): EventsFile {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.workspaces)) return EMPTY_EVENTS
  const workspaces: Record<string, WorkspaceEvent[]> = {}
  for (const [workspaceId, list] of Object.entries(raw.workspaces)) {
    if (!workspaceId || workspaceId.length > 200 || !Array.isArray(list)) continue
    const events: WorkspaceEvent[] = []
    const ids = new Set<string>()
    for (const item of list) {
      if (events.length >= MAX_EVENTS_PER_WORKSPACE) break
      const event = readEvent(
        item,
        events.map((e) => e.name)
      )
      if (!event || ids.has(event.id)) continue
      ids.add(event.id)
      events.push(event)
    }
    if (events.length > 0) workspaces[workspaceId] = events
  }
  return { version: 1, ...(isTime(raw.lastSeen) && { lastSeen: raw.lastSeen }), workspaces }
}

/** A run's summary as kept: one line, at most `MAX_RUN_SUMMARY_LENGTH` characters. */
export function cleanSummary(text: string): string {
  const line = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(line)
  return chars.length > MAX_RUN_SUMMARY_LENGTH
    ? `${chars.slice(0, MAX_RUN_SUMMARY_LENGTH - 1).join('')}…`
    : line
}

/** `event` with `run` as its latest. */
export function withRun(event: WorkspaceEvent, run: EventRun): WorkspaceEvent {
  return { ...event, runs: [run, ...event.runs].slice(0, MAX_EVENT_RUNS) }
}

const RUN_PREFIX = 'event:'

/** A run's terminal id: main gives its shell `BIKUBE_EVENT` by this prefix. */
export const eventRunId = (uuid: string): string => `${RUN_PREFIX}${uuid}`

export const isEventRunId = (id: string): boolean => id.startsWith(RUN_PREFIX)

/** The run's terminal's name in its workspace. */
export const eventRunName = (event: Pick<WorkspaceEvent, 'name'>): string => `Event: ${event.name}`

/**
 * The first prompt every run's agent gets. It holds no single quote, backslash or `$`, so
 * single-quoted it reads the same in sh, bash, zsh and fish; the event's own prompt is never
 * typed, the agent reads it from `board guide`.
 */
export const EVENT_FIRST_PROMPT =
  'You are running as a scheduled Bikube event, in the background with nobody watching. ' +
  'Run: board guide  Read all of it, then do the task under This run. When you are finished, ' +
  'run: board event done  followed by a one-line result in quotes.'

const UUID = ID

/**
 * The line typed into a run's shell: the agent started fresh with `EVENT_FIRST_PROMPT`; Claude
 * Code with Bikube's hooks, `sessionId` (a UUID, else null: it is typed unquoted) and, when the
 * event says so, no permission prompts.
 */
export function eventStartLine(
  event: Pick<WorkspaceEvent, 'agent' | 'skipPermissions'>,
  sessionId: string
): string | null {
  const prompt = `'${EVENT_FIRST_PROMPT}'`
  if (event.agent === 'claude') {
    if (!UUID.test(sessionId)) return null
    const skip = event.skipPermissions ? ' --dangerously-skip-permissions' : ''
    return `claude --settings "$BIKUBE_CLAUDE_SETTINGS" --session-id ${sessionId}${skip} ${prompt}`
  }
  const { plain, promptFlag } = AGENT_PRESETS[event.agent]
  return [plain, promptFlag, prompt].filter(Boolean).join(' ')
}

/**
 * The events whose schedule came due after `since` and by `now`: each at most once however many
 * runs fell in between (the computer slept), and only enabled ones.
 */
export function dueEvents(
  events: readonly WorkspaceEvent[],
  since: number,
  now: number
): WorkspaceEvent[] {
  return events.filter((event) => {
    if (!event.enabled) return false
    const next = nextRun(event.schedule, since)
    return next !== null && next <= now
  })
}

/**
 * The events to run once at launch (`now`): enabled, set to catch up, and with a scheduled time
 * since the schedule was last followed (`lastSeen`; none known, since the event was made), its
 * last run's start counting too, so a run already made for that time is not made twice.
 */
export function missedEvents(
  events: readonly WorkspaceEvent[],
  lastSeen: number | undefined,
  now: number
): WorkspaceEvent[] {
  return events.filter((event) => {
    if (!event.enabled || !event.catchUp) return false
    const since = Math.max(lastSeen ?? event.createdAt, event.runs[0]?.startedAt ?? 0)
    const next = nextRun(event.schedule, since)
    return next !== null && next <= now
  })
}

/** When the event runs next after `now`; null while it is off or never comes. */
export function nextEventRun(event: WorkspaceEvent, now: number): number | null {
  return event.enabled ? nextRun(event.schedule, now) : null
}

/** A duration in words: `42s`, `3m 5s`, `1h 2m`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** How far off `at` is from `now`: `in 4m`, `in 2h`, `in 3d`, `now` under a minute. */
export function formatUntil(at: number, now: number): string {
  const minutes = Math.round((at - now) / 60_000)
  if (minutes < 1) return 'in under a minute'
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `in ${hours}h`
  return `in ${Math.round(hours / 24)}d`
}

/** How long ago `at` was: `just now`, `4m ago`, `2h ago`, `3d ago`. */
export function formatAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export const OUTCOME_LABELS: Record<RunOutcome, string> = {
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  timeout: 'Timed out'
}

/** What `board events` prints: one line per event, or JSON. */
export function formatEventsListing(
  events: readonly WorkspaceEvent[],
  running: (eventId: string) => boolean,
  now: number,
  format: 'text' | 'json'
): string {
  const rows = events.map((event) => {
    const next = nextEventRun(event, now)
    const last = event.runs[0]
    return {
      id: event.id,
      name: event.name,
      schedule: event.schedule,
      agent: event.agent,
      enabled: event.enabled,
      running: running(event.id),
      ...(next !== null && { nextRun: new Date(next).toISOString() }),
      ...(last && {
        lastRun: {
          endedAt: new Date(last.endedAt).toISOString(),
          outcome: last.outcome,
          ...(last.summary && { summary: last.summary })
        }
      })
    }
  })
  if (format === 'json') return `${JSON.stringify(rows, null, 2)}\n`
  if (rows.length === 0) return 'No events.\n'
  return rows
    .map((row) => {
      const state = row.running ? 'running' : row.enabled ? 'on' : 'off'
      const last = row.lastRun
        ? `last ${row.lastRun.outcome}${row.lastRun.summary ? `: ${row.lastRun.summary}` : ''}`
        : 'never ran'
      return `${row.id}  ${row.name}  [${row.schedule}]  ${state}  ${last}\n`
    })
    .join('')
}
