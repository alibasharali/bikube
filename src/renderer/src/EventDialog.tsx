import { useId, useState } from 'react'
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
  EVENT_AGENTS,
  MAX_EVENT_PROMPT_LENGTH,
  type EventAgent,
  type EventField,
  type WorkspaceEvent
} from '../../core/events'
import { saveEvent } from './events'
import { useInstalledAgents } from './installed-agents'
import Modal from './Modal'

type Kind = SchedulePreset['kind']

const KINDS: readonly { kind: Kind; label: string }[] = [
  { kind: 'minutes', label: 'Every few minutes' },
  { kind: 'hours', label: 'Every few hours' },
  { kind: 'daily', label: 'Every day' },
  { kind: 'weekdays', label: 'Weekdays (Mon to Fri)' },
  { kind: 'weekly', label: 'Every week' },
  { kind: 'cron', label: 'Cron expression' }
]

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const agentLabel = (agent: EventAgent): string =>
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
  const preset = schedulePreset(expression)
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
 * New event, or editing one: its name, when it runs (the common schedules as choices, or a cron
 * expression, with the next runs shown as it is set), the agent, and the prompt the agent gets
 * each run.
 */
function EventDialog({
  workspaceId,
  event,
  onDone
}: {
  workspaceId: string
  /** The event being edited; null for a new one. */
  event: WorkspaceEvent | null
  onDone: () => void
}): React.JSX.Element {
  const id = useId()
  const installed = useInstalledAgents()
  const [name, setName] = useState(event?.name ?? '')
  const [prompt, setPrompt] = useState(event?.prompt ?? '')
  const [schedule, setSchedule] = useState<ScheduleDraft>(() =>
    draftOf(event?.schedule ?? '0 9 * * *')
  )
  const [agent, setAgent] = useState<EventAgent>(event?.agent ?? 'claude')
  const [skipPermissions, setSkipPermissions] = useState(event?.skipPermissions === true)
  const [catchUp, setCatchUp] = useState(event?.catchUp === true)
  const [error, setError] = useState<{ field: EventField; message: string } | null>(null)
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
    const saved = saveEvent(workspaceId, event?.id ?? null, {
      name,
      prompt,
      schedule: expression,
      agent,
      enabled: event?.enabled ?? true,
      skipPermissions,
      catchUp
    })
    if (saved.ok) onDone()
    else setError({ field: saved.field, message: saved.message })
  }
  const errorOf = (field: EventField): string | undefined =>
    error?.field === field ? error.message : undefined
  const scheduleError = errorOf('schedule') ?? (parsed.ok ? undefined : parsed.error)
  const timed =
    schedule.kind === 'daily' || schedule.kind === 'weekdays' || schedule.kind === 'weekly'

  return (
    <Modal
      title={event ? 'Edit event' : 'New event'}
      onClose={onDone}
      testId="event-dialog"
      className="modal-event"
    >
      <form
        onSubmit={submit}
        noValidate
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e)
        }}
      >
        <div className="field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            data-testid="event-name"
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
              data-testid="event-error-name"
            >
              {errorOf('name')}
            </p>
          )}
        </div>

        <fieldset className="field event-schedule">
          <legend>Runs</legend>
          <div className="event-schedule-row">
            <select
              aria-label="How often"
              data-testid="event-schedule-kind"
              value={schedule.kind}
              onChange={(e) => change({ kind: e.target.value as Kind })}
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
                data-testid="event-schedule-minutes"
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
                  data-testid="event-schedule-hours"
                  value={schedule.hours}
                  onChange={(e) => change({ hours: Number(e.target.value) })}
                >
                  {HOUR_STEPS.map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? 'every hour' : `every ${n} hours`}
                    </option>
                  ))}
                </select>
                <label className="event-schedule-inline">
                  at minute
                  <input
                    type="number"
                    min={0}
                    max={59}
                    data-testid="event-schedule-minute"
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
                data-testid="event-schedule-weekday"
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
              <label className="event-schedule-inline">
                at
                <input
                  type="time"
                  data-testid="event-schedule-time"
                  value={schedule.time}
                  onChange={(e) => change({ time: e.target.value || '09:00' })}
                />
              </label>
            )}
            {schedule.kind === 'cron' && (
              <input
                className="event-cron"
                aria-label="Cron expression"
                data-testid="event-schedule-cron"
                value={schedule.cron}
                placeholder="*/30 9-17 * * 1-5"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={scheduleError ? true : undefined}
                onChange={(e) => change({ cron: e.target.value })}
              />
            )}
          </div>
          {scheduleError ? (
            <p className="field-error" role="alert" data-testid="event-error-schedule">
              {scheduleError}
            </p>
          ) : (
            <p className="field-hint event-next" data-testid="event-next">
              {schedule.kind === 'cron' && 'minute hour day month weekday, in local time. '}
              {upcoming.length > 0
                ? `Next: ${upcoming.map(whenText).join(' · ')}`
                : `${describeSchedule(expression)} never comes.`}
            </p>
          )}
        </fieldset>

        <div className="field">
          <label htmlFor={`${id}-agent`}>Agent</label>
          <select
            id={`${id}-agent`}
            data-testid="event-agent"
            value={agent}
            onChange={(e) => setAgent(e.target.value as EventAgent)}
          >
            {EVENT_AGENTS.map((a) => {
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

        <div className="field">
          <label htmlFor={`${id}-prompt`}>Prompt</label>
          <textarea
            id={`${id}-prompt`}
            className="event-prompt"
            data-testid="event-prompt"
            value={prompt}
            rows={7}
            maxLength={MAX_EVENT_PROMPT_LENGTH}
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
            <p className="field-error" role="alert" data-testid="event-error-prompt">
              {errorOf('prompt')}
            </p>
          ) : (
            <p className="field-hint" id={`${id}-prompt-hint`}>
              What the agent does each run, in a new session in the workspace folder. It knows it
              runs unattended, may drive the board like the Orchestrator, and can send you a
              notification with buttons. Say so when you want one.
            </p>
          )}
        </div>

        {agent === 'claude' && (
          <div className="event-option">
            <label className="new-card-check">
              <input
                type="checkbox"
                data-testid="event-skip-permissions"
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

        <div className="event-option">
          <label className="new-card-check">
            <input
              type="checkbox"
              data-testid="event-catch-up"
              checked={catchUp}
              aria-describedby={`${id}-catch-up-hint`}
              onChange={(e) => setCatchUp(e.target.checked)}
            />
            Run at launch if a run was missed
          </label>
          <p className="field-hint" id={`${id}-catch-up-hint`}>
            Events only run while Bikube is open. With this on, a run missed while it was closed is
            made up once, right after the next launch.
          </p>
        </div>

        <div className="modal-actions">
          <button type="button" className="btn" data-testid="event-cancel" onClick={onDone}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" data-testid="event-submit">
            {event ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default EventDialog
