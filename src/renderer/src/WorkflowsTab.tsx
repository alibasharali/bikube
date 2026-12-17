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
import { useId, useState } from 'react'
import { describeSchedule } from '../../core/cron'
import {
  formatAgo,
  formatDuration,
  formatUntil,
  MAX_WORKFLOW_PAYLOAD_LENGTH,
  nextWorkflowRun,
  OUTCOME_LABELS,
  type WorkflowRun,
  type RunOutcome,
  type Workflow
} from '../../core/workflows'
import { SYSTEM_WORKFLOWS } from '../../core/system-workflows'
import type { Workspace } from '../../core/workspace-store'
import { useCardStatus } from './card-terminals'
import ConfirmDialog from './ConfirmDialog'
import WorkflowDialog from './WorkflowDialog'
import {
  deleteWorkflow,
  runWorkflowNow,
  setWorkflowEnabled,
  stopWorkflowRun,
  useActiveRuns,
  useWorkflows,
  type ActiveRun
} from './workflows'
import { MENU_ICON, SMALL_ICON } from './icons'
import MenuButton from './MenuButton'
import Modal from './Modal'
import { useNow } from './use-now'

/**
 * The side panel's Workflows tab: the workspace's workflows, agents Bikube starts in the
 * background on a schedule. One row each: whether it is on, its schedule and next run, its run
 * now (with the agent's status line, a click opening its terminal) or its last run's result, and
 * its last runs as dots. New workflow adds one; an SSH workspace has none.
 */
function WorkflowsTab({
  workspace,
  onOpen
}: {
  workspace: Workspace
  /** Opens a run's terminal. */
  onOpen: (shellId: string) => void
}): React.JSX.Element {
  const workflows = useWorkflows(workspace.id)
  const runs = useActiveRuns()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  // The next-run and last-run times are read again every 30 s, a run's duration every second.
  const anyRunning = workflows.some((e) => runs.has(e.id))
  const now = useNow(anyRunning ? 1000 : 30_000)

  if (workspace.host !== undefined) {
    return (
      <div className="workflows-tab" data-testid="workflows">
        <p className="shells-empty" data-testid="workflows-ssh">
          Workflows aren&apos;t available over SSH.
        </p>
      </div>
    )
  }
  const editingWorkflow =
    editing?.id != null ? (workflows.find((e) => e.id === editing.id) ?? null) : null
  return (
    <div className="workflows-tab" data-testid="workflows">
      <div className="shells-tab-header">
        <button
          type="button"
          className="btn btn-small shells-add"
          data-testid="workflow-add"
          onClick={() => setEditing({ id: null })}
        >
          <Plus {...SMALL_ICON} />
          New workflow
        </button>
      </div>
      {workflows.length === 0 && (
        <div className="workflows-empty" data-testid="workflows-empty">
          <CalendarClock size={22} aria-hidden="true" />
          <p className="workflows-empty-title">No workflows yet.</p>
          <p>
            A workflow runs an agent in the background, on a schedule or on demand: it does what its
            prompt says, notifies you when you should act, and exits.
          </p>
        </div>
      )}
      <ul className="workflow-rows" aria-label="Workflows">
        {workflows.map((workflow) => (
          <WorkflowRow
            key={workflow.id}
            workspaceId={workspace.id}
            workflow={workflow}
            run={runs.get(workflow.id)}
            now={now}
            onOpen={onOpen}
            onEdit={() => setEditing({ id: workflow.id })}
          />
        ))}
      </ul>
      {editing && (
        <WorkflowDialog
          workspaceId={workspace.id}
          workflow={editingWorkflow}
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
const runTitle = (run: WorkflowRun): string =>
  `${OUTCOME_LABELS[run.outcome]} · ${dateTime(run.endedAt)} · ${formatDuration(run.endedAt - run.startedAt)}` +
  (run.summary ? `\n${run.summary}` : '')

function WorkflowRow({
  workspaceId,
  workflow,
  run,
  now,
  onOpen,
  onEdit
}: {
  workspaceId: string
  workflow: Workflow
  run: ActiveRun | undefined
  now: number
  onOpen: (shellId: string) => void
  onEdit: () => void
}): React.JSX.Element {
  const [deleting, setDeleting] = useState(false)
  const [running, setRunning] = useState(false)
  const system = workflow.system ? SYSTEM_WORKFLOWS[workflow.system] : null
  const next = nextWorkflowRun(workflow, now)
  const last = workflow.runs[0]
  const state = run ? 'running' : workflow.enabled ? 'on' : 'off'
  const when = !workflow.schedule
    ? ''
    : !workflow.enabled
      ? 'Off'
      : next === null
        ? 'Never comes'
        : `next ${formatUntil(next, now)}`

  return (
    <li
      className="workflow-row"
      data-testid="workflow"
      data-workflow-name={workflow.name}
      data-state={state}
    >
      <div className="workflow-row-head">
        <span className={`workflow-state workflow-state-${state}`} aria-hidden="true">
          {run ? <LoaderCircle {...SMALL_ICON} /> : <CalendarClock {...SMALL_ICON} />}
        </span>
        <button
          type="button"
          className="workflow-name"
          data-testid="workflow-open"
          title={run ? `Open the terminal of ${workflow.name}` : `Edit ${workflow.name}`}
          onClick={run?.shellId ? () => onOpen(run.shellId) : onEdit}
        >
          {workflow.name}
        </button>
        {system && (
          <span
            className="workflow-system-badge"
            data-testid="workflow-system"
            title="Made by Bikube when you asked for what it is for. You can turn it off, change when it runs or remove it; its prompt is Bikube's."
          >
            System
          </span>
        )}
        <span className="workflow-row-actions">
          {workflow.schedule && (
            <span
              className="switch workflow-switch"
              title={workflow.enabled ? 'On: runs on its schedule' : 'Off'}
            >
              <input
                type="checkbox"
                role="switch"
                data-testid="workflow-enabled"
                aria-label={`Run ${workflow.name} on its schedule`}
                checked={workflow.enabled}
                onChange={(e) => setWorkflowEnabled(workspaceId, workflow.id, e.target.checked)}
              />
              <span className="switch-track" aria-hidden="true" />
            </span>
          )}
          {run ? (
            <button
              type="button"
              className="icon-btn"
              data-testid="workflow-stop"
              aria-label={`Stop ${workflow.name}`}
              title="Stop this run"
              onClick={() => stopWorkflowRun(workflow.id)}
            >
              <Square {...SMALL_ICON} />
            </button>
          ) : (
            <button
              type="button"
              className="icon-btn"
              data-testid="workflow-run"
              aria-label={`Run ${workflow.name} now`}
              title="Run now"
              onClick={() => runWorkflowNow(workspaceId, workflow.id)}
            >
              <Play {...SMALL_ICON} />
            </button>
          )}
          <MenuButton
            label={`${workflow.name} actions`}
            menuLabel={`${workflow.name} actions`}
            testId="workflow-menu"
            fixed
          >
            {(act) => (
              <>
                {run?.shellId && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    data-testid="workflow-menu-open"
                    onClick={act(() => onOpen(run.shellId))}
                  >
                    <SquareTerminal {...MENU_ICON} />
                    Open terminal
                  </button>
                )}
                {!run && !system && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    data-testid="workflow-menu-run-with"
                    onClick={act(() => setRunning(true))}
                  >
                    <Play {...MENU_ICON} />
                    Run with payload…
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid="workflow-menu-edit"
                  onClick={act(onEdit)}
                >
                  <Pencil {...MENU_ICON} />
                  {system ? 'Schedule and details…' : 'Edit…'}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item menu-item-danger"
                  data-testid="workflow-menu-delete"
                  onClick={act(() => setDeleting(true))}
                >
                  <Trash2 {...MENU_ICON} />
                  {system ? 'Remove…' : 'Delete…'}
                </button>
              </>
            )}
          </MenuButton>
        </span>
      </div>
      {system && (
        <p className="workflow-purpose" data-testid="workflow-purpose">
          {system.purpose}
        </p>
      )}
      <p className="workflow-schedule-line" data-testid="workflow-schedule">
        <span>{describeSchedule(workflow.schedule)}</span>
        <span
          className="workflow-next-run"
          data-testid="workflow-next-run"
          title={next !== null ? dateTime(next) : undefined}
        >
          {when}
        </span>
      </p>
      {run ? (
        <RunningLine run={run} now={now} onOpen={() => onOpen(run.shellId)} />
      ) : last ? (
        <LastRunLine workflow={workflow} last={last} now={now} />
      ) : (
        <p className="workflow-result workflow-result-none" data-testid="workflow-result">
          Never ran
        </p>
      )}
      {running && (
        <RunDialog
          name={workflow.name}
          onRun={(payload) => {
            setRunning(false)
            runWorkflowNow(workspaceId, workflow.id, payload)
          }}
          onCancel={() => setRunning(false)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={system ? 'Remove system workflow' : 'Delete workflow'}
          message={system ? `Remove "${workflow.name}"?` : `Delete "${workflow.name}"?`}
          detail={
            system
              ? `The diagram stays as it is and is no longer updated.${run ? ' Its run is stopped.' : ''} Bikube asks before making the workflow again.`
              : run
                ? 'Its run is stopped.'
                : undefined
          }
          confirmLabel={system ? 'Remove' : 'Delete'}
          onConfirm={() => {
            setDeleting(false)
            deleteWorkflow(workspaceId, workflow.id)
          }}
          onCancel={() => setDeleting(false)}
        />
      )}
    </li>
  )
}

/** Run with payload…: the text handed to this one run's agent with the workflow's prompt. */
function RunDialog({
  name,
  onRun,
  onCancel
}: {
  name: string
  onRun: (payload: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [payload, setPayload] = useState('')
  const id = useId()
  return (
    <Modal title={`Run ${name}`} onClose={onCancel} testId="workflow-run-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onRun(payload)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) onRun(payload)
        }}
      >
        <div className="field">
          <label htmlFor={`${id}-payload`}>Payload</label>
          <textarea
            id={`${id}-payload`}
            className="workflow-prompt"
            data-testid="workflow-run-payload"
            value={payload}
            rows={5}
            maxLength={MAX_WORKFLOW_PAYLOAD_LENGTH}
            placeholder="What this run should work on: a branch, an issue number, a task…"
            onChange={(e) => setPayload(e.target.value)}
          />
          <p className="field-hint">
            Handed to this run&apos;s agent together with the workflow&apos;s prompt. Leave empty to
            run it as it is.
          </p>
        </div>
        <div className="modal-actions">
          <button
            type="button"
            className="btn"
            data-testid="workflow-run-cancel"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" data-testid="workflow-run-submit">
            Run
          </button>
        </div>
      </form>
    </Modal>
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
      className={
        asks ? 'workflow-result workflow-result-asks' : 'workflow-result workflow-result-running'
      }
      data-testid="workflow-result"
      data-outcome={asks ? 'question' : 'running'}
      title="Open its terminal"
      onClick={onOpen}
    >
      {asks && <MessageCircleQuestion {...SMALL_ICON} />}
      <span className="workflow-result-word">{asks ? 'Needs your answer' : 'Running'}</span>
      <span className="workflow-result-time">{formatDuration(now - run.startedAt)}</span>
      {agentStatus && (
        <span className="workflow-summary" data-testid="workflow-summary">
          {agentStatus}
        </span>
      )}
    </button>
  )
}

/** The last run's result, and the runs before it as dots, oldest first. */
function LastRunLine({
  workflow,
  last,
  now
}: {
  workflow: Workflow
  last: WorkflowRun
  now: number
}): React.JSX.Element {
  const Icon = OUTCOME_ICONS[last.outcome]
  const history = workflow.runs.slice(0, 6).reverse()
  return (
    <div className="workflow-last">
      <p
        className={`workflow-result workflow-result-${last.outcome}`}
        data-testid="workflow-result"
        data-outcome={last.outcome}
        title={runTitle(last)}
      >
        <Icon {...SMALL_ICON} />
        <span className="workflow-result-word">{OUTCOME_LABELS[last.outcome]}</span>
        <span className="workflow-result-time">
          {formatAgo(last.endedAt, now)} · {formatDuration(last.endedAt - last.startedAt)}
        </span>
      </p>
      {history.length > 1 && (
        <span
          className="workflow-history"
          data-testid="workflow-history"
          aria-label="Last runs, oldest first"
        >
          {history.map((run) => (
            <span
              key={run.startedAt}
              className={`workflow-history-dot workflow-history-${run.outcome}`}
              title={runTitle(run)}
              role="img"
              aria-label={`${OUTCOME_LABELS[run.outcome]}, ${dateTime(run.endedAt)}`}
            />
          ))}
        </span>
      )}
      {last.summary && (
        <p className="workflow-summary" data-testid="workflow-summary" title={last.summary}>
          {last.summary}
        </p>
      )}
    </div>
  )
}

export default WorkflowsTab
