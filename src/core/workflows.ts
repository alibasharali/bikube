/**
 * Workflows: a prompt a workspace's agent runs unattended, started by a cron schedule, by the
 * user (Run now) or by any local terminal's `bikube workflow run`, which may pass a payload. Each
 * run is a temporary terminal started in the background (its id `workflow:<uuid>`), running the
 * workflow's agent, and ends when the agent reports it done, its turn ends, it is stopped or it
 * times out. Workflows are this machine's: kept in `<userData>/bikube-workflows.json`, never in
 * the state or sync file. Plain TS: the renderer schedules, main only keeps the file.
 */
import { AGENT_KINDS, AGENT_PRESETS, type AgentKind } from './agent-presets'
import { isBranchName } from './architecture'
import { nextRun, parseCron } from './cron'
import { isSystemWorkflowKind, SYSTEM_WORKFLOWS, type SystemWorkflowKind } from './system-workflows'

export const WORKFLOWS_FILE = 'bikube-workflows.json'
/** The file's name before workflows were called that: read once when the new one is missing. */
export const LEGACY_WORKFLOWS_FILE = 'bikube-events.json'
/** Longest payload a run may be given, in characters. */
export const MAX_WORKFLOW_PAYLOAD_LENGTH = 20_000

export const MAX_WORKFLOW_NAME_LENGTH = 60
export const MAX_WORKFLOW_PROMPT_LENGTH = 20_000
export const MAX_WORKFLOWS_PER_WORKSPACE = 50
/** The runs kept per workflow, newest first. */
export const MAX_WORKFLOW_RUNS = 10
export const MAX_RUN_SUMMARY_LENGTH = 300
/** How often the schedule is looked at, in ms. */
export const WORKFLOWS_TICK_MS = 10_000
/** A run still going after this long is stopped. */
export const WORKFLOW_TIMEOUT_MS = 60 * 60 * 1000

export type WorkflowAgent = 'claude' | AgentKind

export const WORKFLOW_AGENTS: readonly WorkflowAgent[] = ['claude', ...AGENT_KINDS]

const isWorkflowAgent = (value: unknown): value is WorkflowAgent =>
  typeof value === 'string' && (WORKFLOW_AGENTS as readonly string[]).includes(value)

/**
 * How a run ended: `done` and `failed` as the agent reported (a turn that ends unreported is
 * done), `stopped` when its terminal ended first, `timeout` at `WORKFLOW_TIMEOUT_MS`.
 */
export type RunOutcome = 'done' | 'failed' | 'stopped' | 'timeout'

const OUTCOMES: readonly RunOutcome[] = ['done', 'failed', 'stopped', 'timeout']

export interface WorkflowRun {
  startedAt: number
  endedAt: number
  outcome: RunOutcome
  /** The agent's one-line result, or why it failed; absent for none. */
  summary?: string
}

export interface Workflow {
  id: string
  /** Trimmed, never empty, unique in its workspace in any case. */
  name: string
  /** What the agent is told to do each run. */
  prompt: string
  /** A five-field cron expression, local time; '' for none: started only by hand or by command. */
  schedule: string
  agent: WorkflowAgent
  enabled: boolean
  /** Claude Code only: runs with `--dangerously-skip-permissions`. Absent when off. */
  skipPermissions?: true
  /**
   * Run once at launch when a scheduled run was missed while Bikube was closed. Absent when off.
   */
  catchUp?: true
  /**
   * A system workflow (Bikube's own, made when the user asked for what it is for): its name,
   * prompt and agent are the kind's, whatever the file says, and only its schedule, `enabled`
   * and `catchUp` are the user's to change. Absent for the user's and agents' workflows.
   */
  system?: SystemWorkflowKind
  /**
   * The architecture workflow only: the branch it draws, in a checkout of its own. Absent for
   * whatever the workspace folder has checked out.
   */
  branch?: string
  createdAt: number
  /** Its last runs, newest first, at most `MAX_WORKFLOW_RUNS`. */
  runs: WorkflowRun[]
}

export interface WorkflowsFile {
  version: 1
  /**
   * When the schedule was last followed here, in ms: written with every save and at quit, so a
   * launch knows since when runs may have been missed. Absent in a file from before it.
   */
  lastSeen?: number
  /** Each workspace's workflows by workspace id, in list order. */
  workspaces: Record<string, Workflow[]>
}

export const EMPTY_WORKFLOWS: WorkflowsFile = { version: 1, workspaces: {} }

export interface WorkflowInput {
  name: string
  prompt: string
  schedule: string
  agent: WorkflowAgent
  enabled: boolean
  skipPermissions: boolean
  /** Missing is off. */
  catchUp?: boolean
  /** A system workflow's branch; '' or missing for the checked-out one. */
  branch?: string
}

export type WorkflowField = 'name' | 'prompt' | 'schedule'
export type WorkflowCheck =
  { ok: true; value: WorkflowInput } | { ok: false; field: WorkflowField; message: string }

/** `input` trimmed and checked against the workspace's other workflows (`others`' names). */
export function checkWorkflow(input: WorkflowInput, others: readonly string[]): WorkflowCheck {
  const name = input.name.replace(/\s+/g, ' ').trim()
  if (!name) return { ok: false, field: 'name', message: 'Name is required' }
  if (name.length > MAX_WORKFLOW_NAME_LENGTH) {
    return { ok: false, field: 'name', message: 'Name is too long' }
  }
  if (others.some((other) => other.toLowerCase() === name.toLowerCase())) {
    return { ok: false, field: 'name', message: 'A workflow with this name already exists' }
  }
  // No schedule: started only by hand or by `bikube workflow run`.
  const schedule = input.schedule.trim().replace(/\s+/g, ' ')
  if (schedule) {
    const cron = parseCron(schedule)
    if (!cron.ok) return { ok: false, field: 'schedule', message: cron.error }
  }
  const prompt = input.prompt.trimEnd()
  if (!prompt.trim()) return { ok: false, field: 'prompt', message: 'A prompt is required' }
  if (prompt.length > MAX_WORKFLOW_PROMPT_LENGTH) {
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

function readRun(raw: unknown): WorkflowRun | null {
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

function readWorkflow(raw: unknown, names: string[]): Workflow | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ID.test(raw.id)) return null
  if (typeof raw.name !== 'string' || typeof raw.prompt !== 'string') return null
  if (typeof raw.schedule !== 'string' || !isWorkflowAgent(raw.agent)) return null
  // A system workflow's name, prompt and agent are its kind's, never the file's.
  const system = isSystemWorkflowKind(raw.system) ? SYSTEM_WORKFLOWS[raw.system] : null
  const checked = checkWorkflow(
    {
      name: system?.name ?? raw.name,
      prompt: system?.prompt ?? raw.prompt,
      schedule: raw.schedule,
      agent: system ? 'claude' : raw.agent,
      enabled: raw.enabled === true,
      skipPermissions: !system && raw.skipPermissions === true,
      catchUp: raw.catchUp === true
    },
    names
  )
  if (!checked.ok) return null
  const runs = (Array.isArray(raw.runs) ? raw.runs : [])
    .map(readRun)
    .filter((run): run is WorkflowRun => run !== null)
    .slice(0, MAX_WORKFLOW_RUNS)
  const { skipPermissions, catchUp, ...rest } = checked.value
  return {
    id: raw.id.toLowerCase(),
    ...rest,
    ...(skipPermissions && { skipPermissions: true as const }),
    ...(catchUp && { catchUp: true as const }),
    ...(system && { system: system.kind }),
    ...(system && isBranchName(raw.branch) && { branch: raw.branch }),
    createdAt: isTime(raw.createdAt) ? raw.createdAt : 0,
    runs
  }
}

/** The file's workflows, each checked and anything malformed dropped; empty for no file's worth. */
export function validateWorkflowsFile(raw: unknown): WorkflowsFile {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.workspaces)) return EMPTY_WORKFLOWS
  const workspaces: Record<string, Workflow[]> = {}
  for (const [workspaceId, list] of Object.entries(raw.workspaces)) {
    if (!workspaceId || workspaceId.length > 200 || !Array.isArray(list)) continue
    const workflows: Workflow[] = []
    const ids = new Set<string>()
    for (const item of list) {
      if (workflows.length >= MAX_WORKFLOWS_PER_WORKSPACE) break
      const workflow = readWorkflow(
        item,
        workflows.map((e) => e.name)
      )
      if (!workflow || ids.has(workflow.id)) continue
      ids.add(workflow.id)
      workflows.push(workflow)
    }
    if (workflows.length > 0) workspaces[workspaceId] = workflows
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

/** `workflow` with `run` as its latest. */
export function withRun(workflow: Workflow, run: WorkflowRun): Workflow {
  return { ...workflow, runs: [run, ...workflow.runs].slice(0, MAX_WORKFLOW_RUNS) }
}

const RUN_PREFIX = 'workflow:'

/** A run's terminal id: main gives its shell `BIKUBE_WORKFLOW` by this prefix. */
export const workflowRunId = (uuid: string): string => `${RUN_PREFIX}${uuid}`

export const isWorkflowRunId = (id: string): boolean => id.startsWith(RUN_PREFIX)

/** The run's terminal's name in its workspace. */
export const workflowRunName = (workflow: Pick<Workflow, 'name'>): string =>
  `Workflow: ${workflow.name}`

/**
 * The first prompt every run's agent gets. It holds no single quote, backslash or `$`, so
 * single-quoted it reads the same in sh, bash, zsh and fish; the workflow's own prompt is never
 * typed, the agent reads it from `board guide`.
 */
export const WORKFLOW_FIRST_PROMPT =
  'You are running as a Bikube workflow, in the background with nobody watching. ' +
  'Run: board guide  Read all of it, then do the task under This run. When you are finished, ' +
  'run: bikube workflow done  followed by a one-line result in quotes.'

const UUID = ID

/**
 * The line typed into a run's shell: the agent started fresh with `WORKFLOW_FIRST_PROMPT`; Claude
 * Code with Bikube's hooks, `sessionId` (a UUID, else null: it is typed unquoted) and, when the
 * workflow says so, no permission prompts.
 */
export function workflowStartLine(
  workflow: Pick<Workflow, 'agent' | 'skipPermissions'>,
  sessionId: string,
  /**
   * A system workflow's own Claude Code start (`systemClaudeStart`): its settings file, quoted,
   * in place of Bikube's, and its options before the session id.
   */
  system?: { settings: string; args: string }
): string | null {
  const prompt = `'${WORKFLOW_FIRST_PROMPT}'`
  if (workflow.agent === 'claude') {
    if (!UUID.test(sessionId)) return null
    const skip = workflow.skipPermissions ? ' --dangerously-skip-permissions' : ''
    const settings = system?.settings ?? '"$BIKUBE_CLAUDE_SETTINGS"'
    const extra = system ? ` ${system.args}` : ' --plugin-dir "$BIKUBE_EXTRAS"'
    return `claude --settings ${settings}${extra} --session-id ${sessionId}${skip} ${prompt}`
  }
  const { plain, promptFlag } = AGENT_PRESETS[workflow.agent]
  return [plain, promptFlag, prompt].filter(Boolean).join(' ')
}

/**
 * The workflows whose schedule came due after `since` and by `now`: each at most once however many
 * runs fell in between (the computer slept), and only enabled ones.
 */
export function dueWorkflows(
  workflows: readonly Workflow[],
  since: number,
  now: number
): Workflow[] {
  return workflows.filter((workflow) => {
    if (!workflow.enabled) return false
    const next = nextRun(workflow.schedule, since)
    return next !== null && next <= now
  })
}

/**
 * The workflows to run once at launch (`now`): enabled, set to catch up, and with a scheduled time
 * since the schedule was last followed (`lastSeen`; none known, since the workflow was made), its
 * last run's start counting too, so a run already made for that time is not made twice.
 */
export function missedWorkflows(
  workflows: readonly Workflow[],
  lastSeen: number | undefined,
  now: number
): Workflow[] {
  return workflows.filter((workflow) => {
    if (!workflow.enabled || !workflow.catchUp) return false
    const since = Math.max(lastSeen ?? workflow.createdAt, workflow.runs[0]?.startedAt ?? 0)
    const next = nextRun(workflow.schedule, since)
    return next !== null && next <= now
  })
}

/** When the workflow runs next after `now`; null while it is off or never comes. */
export function nextWorkflowRun(workflow: Workflow, now: number): number | null {
  return workflow.enabled ? nextRun(workflow.schedule, now) : null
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

/** What `board workflows` prints: one line per workflow, or JSON. */
export function formatWorkflowsListing(
  workflows: readonly Workflow[],
  running: (workflowId: string) => boolean,
  now: number,
  format: 'text' | 'json'
): string {
  const rows = workflows.map((workflow) => {
    const next = nextWorkflowRun(workflow, now)
    const last = workflow.runs[0]
    return {
      id: workflow.id,
      name: workflow.name,
      schedule: workflow.schedule,
      agent: workflow.agent,
      enabled: workflow.enabled,
      ...(workflow.system && { system: true }),
      running: running(workflow.id),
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
  if (rows.length === 0) return 'No workflows.\n'
  return rows
    .map((row) => {
      const state = row.running ? 'running' : row.enabled ? 'on' : 'off'
      const last = row.lastRun
        ? `last ${row.lastRun.outcome}${row.lastRun.summary ? `: ${row.lastRun.summary}` : ''}`
        : 'never ran'
      const state2 = row.schedule ? state : row.running ? 'running' : 'on demand'
      const kind = row.system ? '  (system)' : ''
      return `${row.id}  ${row.name}${kind}  [${row.schedule || 'no schedule'}]  ${state2}  ${last}\n`
    })
    .join('')
}

/** A run's payload as kept: at most `MAX_WORKFLOW_PAYLOAD_LENGTH` characters, trailing space cut. */
export function checkPayload(
  text: string
): { ok: true; value: string } | { ok: false; error: string } {
  const value = text.replace(/\r\n?/g, '\n').trimEnd()
  if (Array.from(value).length > MAX_WORKFLOW_PAYLOAD_LENGTH) {
    return {
      ok: false,
      error: `board: the payload is over ${MAX_WORKFLOW_PAYLOAD_LENGTH} characters`
    }
  }
  return { ok: true, value }
}

/** What `bikube workflow show` prints: every field as `create` takes it, then the prompt. */
export function formatWorkflow(workflow: Workflow, running: boolean, now: number): string {
  const next = nextWorkflowRun(workflow, now)
  const last = workflow.runs[0]
  const lines = [
    `id: ${workflow.id}`,
    `name: ${workflow.name}`,
    ...(workflow.system
      ? [
          `system: ${SYSTEM_WORKFLOWS[workflow.system].purpose} Only the user changes or removes it.`
        ]
      : []),
    `schedule: ${workflow.schedule || 'none (run on demand)'}`,
    `agent: ${workflow.agent}`,
    `enabled: ${workflow.enabled}`,
    `skip permissions: ${workflow.skipPermissions === true}`,
    `catch up at launch: ${workflow.catchUp === true}`,
    `running: ${running}`,
    ...(next !== null ? [`next run: ${new Date(next).toISOString()}`] : []),
    ...(last
      ? [
          `last run: ${last.outcome} ${new Date(last.endedAt).toISOString()}${last.summary ? ` ${last.summary}` : ''}`
        ]
      : []),
    '',
    'prompt:',
    workflow.prompt
  ]
  return `${lines.join('\n')}\n`
}
