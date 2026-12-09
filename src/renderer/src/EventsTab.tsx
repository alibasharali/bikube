import {
  CalendarClock,
  Check,
  CircleSlash,
  LoaderCircle,
  MessageCircleQuestion,
  Pencil,
  Play,
  Plus,
  Square,
  SquareTerminal,
  TimerOff,
  Trash2,
  X
} from 'lucide-react'
import { useState } from 'react'
import { describeSchedule } from '../../core/cron'
import {
  formatAgo,
  formatDuration,
  formatUntil,
  nextEventRun,
  OUTCOME_LABELS,
  type EventRun,
  type RunOutcome,
  type WorkspaceEvent
} from '../../core/events'
import type { Workspace } from '../../core/workspace-store'
import { useCardStatus } from './card-terminals'
import ConfirmDialog from './ConfirmDialog'
import EventDialog from './EventDialog'
import {
  deleteEvent,
  runEventNow,
  setEventEnabled,
  stopEventRun,
  useActiveRuns,
  useWorkspaceEvents,
  type ActiveRun
} from './events'
import { MENU_ICON, SMALL_ICON } from './icons'
import MenuButton from './MenuButton'
import { useNow } from './use-now'

/**
 * The side panel's Events tab: the workspace's scheduled events, agents Bikube starts in the
 * background on a schedule. One row each: whether it is on, its schedule and next run, its run
 * now (with the agent's status line, a click opening its terminal) or its last run's result, and
 * its last runs as dots. New event adds one; an SSH workspace has none.
 */
function EventsTab({
  workspace,
  onOpen
}: {
  workspace: Workspace
  /** Opens a run's terminal. */
  onOpen: (shellId: string) => void
}): React.JSX.Element {
  const events = useWorkspaceEvents(workspace.id)
  const runs = useActiveRuns()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  // The next-run and last-run times are read again every 30 s, a run's duration every second.
  const anyRunning = events.some((e) => runs.has(e.id))
  const now = useNow(anyRunning ? 1000 : 30_000)

  if (workspace.host !== undefined) {
    return (
      <div className="events-tab" data-testid="events">
        <p className="shells-empty" data-testid="events-ssh">
          Events aren&apos;t available over SSH.
        </p>
      </div>
    )
  }
  const editingEvent =
    editing?.id != null ? (events.find((e) => e.id === editing.id) ?? null) : null
  return (
    <div className="events-tab" data-testid="events">
      <div className="shells-tab-header">
        <button
          type="button"
          className="btn btn-small shells-add"
          data-testid="event-add"
          onClick={() => setEditing({ id: null })}
        >
          <Plus {...SMALL_ICON} />
          New event
        </button>
      </div>
      {events.length === 0 && (
        <div className="events-empty" data-testid="events-empty">
          <CalendarClock size={22} aria-hidden="true" />
          <p className="events-empty-title">No events yet.</p>
          <p>
            An event runs an agent on a schedule, in the background: it does what its prompt says,
            notifies you when you should act, and exits.
          </p>
        </div>
      )}
      <ul className="event-rows" aria-label="Events">
        {events.map((event) => (
          <EventRow
            key={event.id}
            workspaceId={workspace.id}
            event={event}
            run={runs.get(event.id)}
            now={now}
            onOpen={onOpen}
            onEdit={() => setEditing({ id: event.id })}
          />
        ))}
      </ul>
      {editing && (
        <EventDialog
          workspaceId={workspace.id}
          event={editingEvent}
          onDone={() => setEditing(null)}
        />
      )}
    </div>
  )
}

const OUTCOME_ICONS: Record<RunOutcome, typeof Check> = {
  done: Check,
  failed: X,
  stopped: CircleSlash,
  timeout: TimerOff
}

const dateTime = (at: number): string =>
  new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

/** A past run in one line, for the dots' tooltips. */
const runTitle = (run: EventRun): string =>
  `${OUTCOME_LABELS[run.outcome]} · ${dateTime(run.endedAt)} · ${formatDuration(run.endedAt - run.startedAt)}` +
  (run.summary ? `\n${run.summary}` : '')

function EventRow({
  workspaceId,
  event,
  run,
  now,
  onOpen,
  onEdit
}: {
  workspaceId: string
  event: WorkspaceEvent
  run: ActiveRun | undefined
  now: number
  onOpen: (shellId: string) => void
  onEdit: () => void
}): React.JSX.Element {
  const [deleting, setDeleting] = useState(false)
  const next = nextEventRun(event, now)
  const last = event.runs[0]
  const state = run ? 'running' : event.enabled ? 'on' : 'off'
  const when = !event.enabled
    ? 'Off'
    : next === null
      ? 'Never comes'
      : `next ${formatUntil(next, now)}`

  return (
    <li className="event-row" data-testid="event" data-event-name={event.name} data-state={state}>
      <div className="event-row-head">
        <span className={`event-state event-state-${state}`} aria-hidden="true">
          {run ? <LoaderCircle {...SMALL_ICON} /> : <CalendarClock {...SMALL_ICON} />}
        </span>
        <button
          type="button"
          className="event-name"
          data-testid="event-open"
          title={run ? `Open the terminal of ${event.name}` : `Edit ${event.name}`}
          onClick={run ? () => onOpen(run.shellId) : onEdit}
        >
          {event.name}
        </button>
        <span className="event-row-actions">
          <span
            className="switch event-switch"
            title={event.enabled ? 'On: runs on its schedule' : 'Off'}
          >
            <input
              type="checkbox"
              role="switch"
              data-testid="event-enabled"
              aria-label={`Run ${event.name} on its schedule`}
              checked={event.enabled}
              onChange={(e) => setEventEnabled(workspaceId, event.id, e.target.checked)}
            />
            <span className="switch-track" aria-hidden="true" />
          </span>
          {run ? (
            <button
              type="button"
              className="icon-btn"
              data-testid="event-stop"
              aria-label={`Stop ${event.name}`}
              title="Stop this run"
              onClick={() => stopEventRun(event.id)}
            >
              <Square {...SMALL_ICON} />
            </button>
          ) : (
            <button
              type="button"
              className="icon-btn"
              data-testid="event-run"
              aria-label={`Run ${event.name} now`}
              title="Run now"
              onClick={() => runEventNow(workspaceId, event.id)}
            >
              <Play {...SMALL_ICON} />
            </button>
          )}
          <MenuButton
            label={`${event.name} actions`}
            menuLabel={`${event.name} actions`}
            testId="event-menu"
            fixed
          >
            {(act) => (
              <>
                {run && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    data-testid="event-menu-open"
                    onClick={act(() => onOpen(run.shellId))}
                  >
                    <SquareTerminal {...MENU_ICON} />
                    Open terminal
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid="event-menu-edit"
                  onClick={act(onEdit)}
                >
                  <Pencil {...MENU_ICON} />
                  Edit…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item menu-item-danger"
                  data-testid="event-menu-delete"
                  onClick={act(() => setDeleting(true))}
                >
                  <Trash2 {...MENU_ICON} />
                  Delete…
                </button>
              </>
            )}
          </MenuButton>
        </span>
      </div>
      <p className="event-schedule-line" data-testid="event-schedule">
        <span>{describeSchedule(event.schedule)}</span>
        <span
          className="event-next-run"
          data-testid="event-next-run"
          title={next !== null ? dateTime(next) : undefined}
        >
          {when}
        </span>
      </p>
      {run ? (
        <RunningLine run={run} now={now} onOpen={() => onOpen(run.shellId)} />
      ) : last ? (
        <LastRunLine event={event} last={last} now={now} />
      ) : (
        <p className="event-result event-result-none" data-testid="event-result">
          Never ran
        </p>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete event"
          message={`Delete "${event.name}"?`}
          detail={run ? 'Its run is stopped.' : undefined}
          confirmLabel="Delete"
          onConfirm={() => {
            setDeleting(false)
            deleteEvent(workspaceId, event.id)
          }}
          onCancel={() => setDeleting(false)}
        />
      )}
    </li>
  )
}

/** The run going now: how long, and the agent's status line; a click opens its terminal. */
function RunningLine({
  run,
  now,
  onOpen
}: {
  run: ActiveRun
  now: number
  onOpen: () => void
}): React.JSX.Element {
  const { agentStatus, activity } = useCardStatus(run.shellId)
  const asks = activity === 'question'
  return (
    <button
      type="button"
      className={asks ? 'event-result event-result-asks' : 'event-result event-result-running'}
      data-testid="event-result"
      data-outcome={asks ? 'question' : 'running'}
      title="Open its terminal"
      onClick={onOpen}
    >
      {asks && <MessageCircleQuestion {...SMALL_ICON} />}
      <span className="event-result-word">{asks ? 'Needs your answer' : 'Running'}</span>
      <span className="event-result-time">{formatDuration(now - run.startedAt)}</span>
      {agentStatus && (
        <span className="event-summary" data-testid="event-summary">
          {agentStatus}
        </span>
      )}
    </button>
  )
}

/** The last run's result, and the runs before it as dots, oldest first. */
function LastRunLine({
  event,
  last,
  now
}: {
  event: WorkspaceEvent
  last: EventRun
  now: number
}): React.JSX.Element {
  const Icon = OUTCOME_ICONS[last.outcome]
  const history = event.runs.slice(0, 6).reverse()
  return (
    <div className="event-last">
      <p
        className={`event-result event-result-${last.outcome}`}
        data-testid="event-result"
        data-outcome={last.outcome}
        title={runTitle(last)}
      >
        <Icon {...SMALL_ICON} />
        <span className="event-result-word">{OUTCOME_LABELS[last.outcome]}</span>
        <span className="event-result-time">
          {formatAgo(last.endedAt, now)} · {formatDuration(last.endedAt - last.startedAt)}
        </span>
      </p>
      {history.length > 1 && (
        <span
          className="event-history"
          data-testid="event-history"
          aria-label="Last runs, oldest first"
        >
          {history.map((run) => (
            <span
              key={run.startedAt}
              className={`event-history-dot event-history-${run.outcome}`}
              title={runTitle(run)}
              role="img"
              aria-label={`${OUTCOME_LABELS[run.outcome]}, ${dateTime(run.endedAt)}`}
            />
          ))}
        </span>
      )}
      {last.summary && (
        <p className="event-summary" data-testid="event-summary" title={last.summary}>
          {last.summary}
        </p>
      )}
    </div>
  )
}

export default EventsTab
