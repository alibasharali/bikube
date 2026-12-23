import { useEffect, useId, useState } from 'react'
import { AGENT_PRESETS } from '../../core/agent-presets'
import {
  describeSchedule,
  HOUR_STEPS,
  MINUTE_STEPS,
  nextRun,
  parseCron,
  presetCron,
  schedulePreset,
  type SchedulePreset
} from '../../core/cron'
import {
  WORKFLOW_AGENTS,
  MAX_WORKFLOW_PROMPT_LENGTH,
  type WorkflowAgent,
  type WorkflowField,
  type Workflow
} from '../../core/workflows'
import { SYSTEM_WORKFLOWS } from '../../core/system-workflows'
import { saveWorkflow } from './workflows'
import { useInstalledAgents } from './installed-agents'
import { workspaceStore } from './store'
import Modal from './Modal'

/** A schedule's shape in the dialog, or `manual`: no schedule, run only on demand. */
type Kind = SchedulePreset['kind'] | 'manual'

const KINDS: readonly { kind: Kind; label: string }[] = [
  { kind: 'minutes', label: 'Every few minutes' },
  { kind: 'hours', label: 'Every few hours' },
  { kind: 'daily', label: 'Every day' },
  { kind: 'weekdays', label: 'Weekdays (Mon to Fri)' },
  { kind: 'weekly', label: 'Every week' },
  { kind: 'cron', label: 'Cron expression' },
  { kind: 'manual', label: 'On demand (no schedule)' }
]

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const agentLabel = (agent: WorkflowAgent): string =>
  agent === 'claude' ? 'Claude Code' : AGENT_PRESETS[agent].label

const pad = (n: number): string => String(n).padStart(2, '0')

/** The dialog's schedule fields: every value kept while the kind changes, so nothing typed is lost. */
interface ScheduleDraft {
  kind: Kind
  minutes: number
  hours: number
  /** `HH:MM`, for the daily, weekday and weekly choices. */
  time: string
  /** The minute past the hour, for Every few hours. */
  minute: number
  weekday: number
  cron: string
}

function draftOf(expression: string): ScheduleDraft {
  const preset: SchedulePreset | { kind: 'manual' } = expression.trim()
    ? schedulePreset(expression)
    : { kind: 'manual' }
  const draft: ScheduleDraft = {
    kind: preset.kind,
    minutes: 15,
    hours: 1,
    time: '09:00',
    minute: 0,
    weekday: 1,
    cron: expression
  }
  switch (preset.kind) {
    case 'minutes':
      return { ...draft, minutes: preset.every }
    case 'hours':
      return { ...draft, hours: preset.every, minute: preset.minute }
    case 'daily':
    case 'weekdays':
      return { ...draft, time: `${pad(preset.hour)}:${pad(preset.minute)}` }
    case 'weekly':
      return {
        ...draft,
        weekday: preset.weekday,
        time: `${pad(preset.hour)}:${pad(preset.minute)}`
      }
    case 'cron':
    case 'manual':
      return draft
  }
}

function cronOf(draft: ScheduleDraft): string {
  const [h, m] = draft.time.split(':').map(Number)
  const hour = Number.isInteger(h) ? h : 9
  const minute = Number.isInteger(m) ? m : 0
  switch (draft.kind) {
    case 'minutes':
      return presetCron({ kind: 'minutes', every: draft.minutes })
    case 'hours':
      return presetCron({ kind: 'hours', every: draft.hours, minute: draft.minute })
    case 'daily':
      return presetCron({ kind: 'daily', hour, minute })
    case 'weekdays':
      return presetCron({ kind: 'weekdays', hour, minute })
    case 'weekly':
      return presetCron({ kind: 'weekly', weekday: draft.weekday, hour, minute })
    case 'cron':
      return draft.cron.trim()
    case 'manual':
      return ''
  }
}

const whenText = (at: number): string =>
  new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

/**
 * New workflow, or editing one: its name, when it runs (the common schedules as choices, or a cron
 * expression, with the next runs shown as it is set), the agent, and the prompt the agent gets
 * each run.
 */
function WorkflowDialog({
  workspaceId,
  workflow,
  onDone
}: {
  workspaceId: string
  /** The workflow being edited; null for a new one. */
  workflow: Workflow | null
  onDone: () => void
}): React.JSX.Element {
  const id = useId()
  const installed = useInstalledAgents()
  const [name, setName] = useState(workflow?.name ?? '')
  const [prompt, setPrompt] = useState(workflow?.prompt ?? '')
  const [schedule, setSchedule] = useState<ScheduleDraft>(() =>
    draftOf(workflow ? workflow.schedule : '0 9 * * *')
  )
  const [agent, setAgent] = useState<WorkflowAgent>(workflow?.agent ?? 'claude')
  const [skipPermissions, setSkipPermissions] = useState(workflow?.skipPermissions === true)
  const [catchUp, setCatchUp] = useState(workflow?.catchUp === true)
  // The architecture workflow's branch: '' for whatever is checked out.
  const [branch, setBranch] = useState(workflow?.branch ?? '')
  const [branches, setBranches] = useState<string[]>([])
  // The branch Bikube finds as the repository's default, drawn when none is picked.
  const [found, setFound] = useState('')
  const isSystem = workflow?.system !== undefined
  useEffect(() => {
    if (!isSystem) return
    const folder = workspaceStore.getState().workspaces.find((w) => w.id === workspaceId)?.directory
    if (!folder) return
    let current = true
    void window.bikube.git
      .branches(folder)
      .then((list) => {
        if (current && list) setBranches(list.local)
      })
      .catch(() => {})
    void window.bikube.architecture
      .status(workspaceId, folder)
      .then((status) => {
        if (current) setFound(status.defaultBranch ?? '')
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [isSystem, workspaceId])
  const [error, setError] = useState<{ field: WorkflowField; message: string } | null>(null)
  const [openedAt] = useState(() => Date.now())

  const expression = cronOf(schedule)
  const parsed = parseCron(expression)
  // The next three runs, so a schedule reads as what it will do.
  const upcoming: number[] = []
  if (parsed.ok) {
    let after = openedAt
    for (let i = 0; i < 3; i++) {
      const next = nextRun(expression, after)
      if (next === null) break
      upcoming.push(next)
      after = next
    }
  }
  const change = (patch: Partial<ScheduleDraft>): void => {
    setSchedule({ ...schedule, ...patch })
    if (error?.field === 'schedule') setError(null)
  }

  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    const saved = saveWorkflow(workspaceId, workflow?.id ?? null, {
      name,
      prompt,
      schedule: expression,
      agent,
      enabled: workflow?.enabled ?? true,
      skipPermissions,
      catchUp: catchUp && !manual,
      branch
    })
    if (saved.ok) onDone()
    else setError({ field: saved.field, message: saved.message })
  }
  const errorOf = (field: WorkflowField): string | undefined =>
    error?.field === field ? error.message : undefined
  const manual = schedule.kind === 'manual'
  const scheduleError = manual
    ? undefined
    : (errorOf('schedule') ?? (parsed.ok ? undefined : parsed.error))
  const timed =
    schedule.kind === 'daily' || schedule.kind === 'weekdays' || schedule.kind === 'weekly'

  // A system workflow: what it is for in place of its name, its prompt shown but not changed.
  const system = workflow?.system ? SYSTEM_WORKFLOWS[workflow.system] : null

  return (
    <Modal
      title={system ? system.name : workflow ? 'Edit workflow' : 'New workflow'}
      onClose={onDone}
      testId="workflow-dialog"
      className="modal-workflow"
    >
      <form
        onSubmit={submit}
        noValidate
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e)
        }}
      >
        {system && (
          <div className="workflow-system-note" data-testid="workflow-system-note">
            <span className="workflow-system-badge">System workflow</span>
            <p>{system.description}</p>
          </div>
        )}
        {!system && (
          <div className="field">
            <label htmlFor={`${id}-name`}>Name</label>
            <input
              id={`${id}-name`}
              data-testid="workflow-name"
              value={name}
              placeholder="Nightly review"
              autoComplete="off"
              aria-invalid={errorOf('name') ? true : undefined}
              aria-describedby={errorOf('name') ? `${id}-name-error` : undefined}
              onChange={(e) => {
                setName(e.target.value)
                if (error?.field === 'name') setError(null)
              }}
            />
            {errorOf('name') && (
              <p
                className="field-error"
                id={`${id}-name-error`}
                role="alert"
                data-testid="workflow-error-name"
              >
                {errorOf('name')}
              </p>
            )}
          </div>
        )}

        <fieldset className="field workflow-schedule">
          <legend>Runs</legend>
          <div className="workflow-schedule-row">
            <select
              aria-label="How often"
              data-testid="workflow-schedule-kind"
              value={schedule.kind}
              onChange={(e) => {
                const kind = e.target.value as Kind
                // From no schedule to a cron expression: one to start from.
                change(
                  kind === 'cron' && !schedule.cron.trim() ? { kind, cron: '0 9 * * *' } : { kind }
                )
              }}
            >
              {KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
            {schedule.kind === 'minutes' && (
              <select
                aria-label="Minutes between runs"
                data-testid="workflow-schedule-minutes"
                value={schedule.minutes}
                onChange={(e) => change({ minutes: Number(e.target.value) })}
              >
                {MINUTE_STEPS.map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? 'every minute' : `every ${n} minutes`}
                  </option>
                ))}
              </select>
            )}
            {schedule.kind === 'hours' && (
              <>
                <select
                  aria-label="Hours between runs"
                  data-testid="workflow-schedule-hours"
                  value={schedule.hours}
                  onChange={(e) => change({ hours: Number(e.target.value) })}
                >
                  {HOUR_STEPS.map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? 'every hour' : `every ${n} hours`}
                    </option>
                  ))}
                </select>
                <label className="workflow-schedule-inline">
                  at minute
                  <input
                    type="number"
                    min={0}
                    max={59}
                    data-testid="workflow-schedule-minute"
                    value={schedule.minute}
                    onChange={(e) =>
                      change({
                        minute: Math.min(59, Math.max(0, Math.floor(Number(e.target.value) || 0)))
                      })
                    }
                  />
                </label>
              </>
            )}
            {schedule.kind === 'weekly' && (
              <select
                aria-label="Day of the week"
                data-testid="workflow-schedule-weekday"
                value={schedule.weekday}
                onChange={(e) => change({ weekday: Number(e.target.value) })}
              >
                {WEEKDAYS.map((day, index) => (
                  <option key={day} value={index}>
                    on {day}
                  </option>
                ))}
              </select>
            )}
            {timed && (
              <label className="workflow-schedule-inline">
                at
                <input
                  type="time"
                  data-testid="workflow-schedule-time"
                  value={schedule.time}
                  onChange={(e) => change({ time: e.target.value || '09:00' })}
                />
              </label>
            )}
            {schedule.kind === 'cron' && (
              <input
                className="workflow-cron"
                aria-label="Cron expression"
                data-testid="workflow-schedule-cron"
                value={schedule.cron}
                placeholder="*/30 9-17 * * 1-5"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={scheduleError ? true : undefined}
                onChange={(e) => change({ cron: e.target.value })}
              />
            )}
          </div>
          {manual ? (
            <p className="field-hint" data-testid="workflow-next">
              No schedule: it runs when you press Run now, or when an agent runs{' '}
              <code>bikube workflow run</code>, which can hand it a payload.
            </p>
          ) : scheduleError ? (
            <p className="field-error" role="alert" data-testid="workflow-error-schedule">
              {scheduleError}
            </p>
          ) : (
            <p className="field-hint workflow-next" data-testid="workflow-next">
              {schedule.kind === 'cron' && 'minute hour day month weekday, in local time. '}
              {upcoming.length > 0
                ? `Next: ${upcoming.map(whenText).join(' · ')}`
                : `${describeSchedule(expression)} never comes.`}
            </p>
          )}
        </fieldset>

        {!system && (
          <div className="field">
            <label htmlFor={`${id}-agent`}>Agent</label>
            <select
              id={`${id}-agent`}
              data-testid="workflow-agent"
              value={agent}
              onChange={(e) => setAgent(e.target.value as WorkflowAgent)}
            >
              {WORKFLOW_AGENTS.map((a) => {
                const missing = installed !== null && !installed.has(a) && a !== agent
                return (
                  <option key={a} value={a} disabled={missing}>
                    {agentLabel(a)}
                    {missing ? ' (not installed)' : ''}
                  </option>
                )
              })}
            </select>
          </div>
        )}

        <div className="field">
          <label htmlFor={`${id}-prompt`}>Prompt</label>
          <textarea
            id={`${id}-prompt`}
            className="workflow-prompt"
            data-testid="workflow-prompt"
            value={prompt}
            readOnly={system !== null}
            rows={7}
            maxLength={MAX_WORKFLOW_PROMPT_LENGTH}
            placeholder={
              'Check the open pull requests of this repository. If one has failing checks, notify me with a button that opens it.'
            }
            aria-invalid={errorOf('prompt') ? true : undefined}
            aria-describedby={`${id}-prompt-hint`}
            onChange={(e) => {
              setPrompt(e.target.value)
              if (error?.field === 'prompt') setError(null)
            }}
          />
          {errorOf('prompt') ? (
            <p className="field-error" role="alert" data-testid="workflow-error-prompt">
              {errorOf('prompt')}
            </p>
          ) : system ? (
            <p className="field-hint" id={`${id}-prompt-hint`}>
              Bikube’s own prompt, shown so you know what the run does; it can’t be changed. The run
              uses Claude Code with only the permissions this job needs: it reads the project,
              writes in Bikube’s own data folder and runs Archify.
            </p>
          ) : (
            <p className="field-hint" id={`${id}-prompt-hint`}>
              What the agent does each run, in a new session in the workspace folder. It knows it
              runs unattended, gets the payload a run was started with, may drive the board like the
              Orchestrator, and can send you a notification with buttons. Say so when you want one.
            </p>
          )}
        </div>

        {agent === 'claude' && !system && (
          <div className="workflow-option">
            <label className="new-card-check">
              <input
                type="checkbox"
                data-testid="workflow-skip-permissions"
                checked={skipPermissions}
                aria-describedby={`${id}-skip-hint`}
                onChange={(e) => setSkipPermissions(e.target.checked)}
              />
              Skip permission prompts
            </label>
            <p className="field-hint" id={`${id}-skip-hint`}>
              {skipPermissions
                ? 'Runs with --dangerously-skip-permissions: the agent runs any command and edits any file without asking. Only for prompts you trust.'
                : 'Off: when the agent needs a permission its settings do not allow, the run waits and you get a notification to answer it.'}
            </p>
          </div>
        )}

        {system && (
          <div className="field">
            <label htmlFor={`${id}-branch`}>Default branch</label>
            <select
              id={`${id}-branch`}
              data-testid="workflow-branch"
              value={branch}
              aria-describedby={`${id}-branch-hint`}
              onChange={(e) => setBranch(e.target.value)}
            >
              <option value="">{found ? `Automatic (${found})` : 'Automatic'}</option>
              {[...new Set([...(branch ? [branch] : []), ...branches])].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <p className="field-hint" id={`${id}-branch-hint`}>
              {`The diagram is always drawn from ${branch || found || 'the repository’s default branch'}, never from whatever you have checked out: Bikube reads it from a checkout of its own and never switches yours. On another branch, the Architecture page compares that branch with this one.`}
            </p>
          </div>
        )}

        {!manual && (
          <div className="workflow-option">
            <label className="new-card-check">
              <input
                type="checkbox"
                data-testid="workflow-catch-up"
                checked={catchUp}
                aria-describedby={`${id}-catch-up-hint`}
                onChange={(e) => setCatchUp(e.target.checked)}
              />
              Run at launch if a run was missed
            </label>
            <p className="field-hint" id={`${id}-catch-up-hint`}>
              Workflows only run while Bikube is open. With this on, a run missed while it was
              closed is made up once, right after the next launch.
            </p>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="btn" data-testid="workflow-cancel" onClick={onDone}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" data-testid="workflow-submit">
            {workflow ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default WorkflowDialog
