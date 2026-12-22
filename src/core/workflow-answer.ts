/**
 * `board notify` and `board workflow` (`bikube workflow`) as the renderer answers them, from any
 * local terminal: it knows the calling terminal and its workspace; what keeps the notifications
 * and runs the workflows is passed in. Plain TS.
 */
import type { BoardCommand } from './board-args'
import { callingTerminal } from './board-commands'
import type { BoardReply } from './board-protocol'
import { checkNotification, type NotificationButton, type NotificationTone } from './notifications'
import {
  checkPayload,
  cleanSummary,
  formatWorkflow,
  formatWorkflowsListing,
  type Workflow,
  type WorkflowCheck,
  type WorkflowInput
} from './workflows'
import { isReservedWorkflowName, type SystemWorkflowKind } from './system-workflows'
import type { Workspace } from './workspace-store'

export type WorkflowCommand = Extract<
  BoardCommand,
  { command: 'notify' | 'workflow' | 'architecture' }
>

export const isWorkflowCommand = (command: BoardCommand): command is WorkflowCommand =>
  command.command === 'notify' ||
  command.command === 'workflow' ||
  command.command === 'architecture'

/** A notification as an agent posts it, checked. */
export interface PostedNotification {
  title: string
  body: string
  tone: NotificationTone
  buttons: NotificationButton[]
  workspaceId: string
  workspace: string
  /** The posting terminal's title. */
  source: string
  terminalId: string
}

export interface WorkflowAnswers {
  /** Adds the notification to the app's list and tells the user; answers with its id. */
  notify?: (notification: PostedNotification) => string
  /** The workspace's workflows, in list order. */
  workflows?: (workspaceId: string) => readonly Workflow[]
  /** Whether the workflow has a run going. */
  running?: (workflowId: string) => boolean
  /** Starts a run of the workflow now with `payload` ('' for none); false when it couldn't. */
  run?: (workspaceId: string, workflowId: string, payload: string) => boolean
  /**
   * Ends the run whose terminal is `terminalId` with the agent's result; false when the terminal
   * is no workflow run (or its run is over).
   */
  finish?: (terminalId: string, outcome: 'done' | 'failed', summary: string) => boolean
  /** Adds a workflow to the workspace, checked; answers with its id or the refusal. */
  create?: (
    workspaceId: string,
    input: WorkflowInput
  ) => { ok: true; id: string } | Extract<WorkflowCheck, { ok: false }>
  setEnabled?: (workspaceId: string, workflowId: string, enabled: boolean) => void
  /**
   * `board architecture publish|changelog` from the architecture diagram's run: answered once
   * main has checked the run's work folder.
   */
  architecture?: (
    workspace: Workspace,
    terminalId: string,
    command: Extract<BoardCommand, { command: 'architecture' }>
  ) => Promise<BoardReply>
  /**
   * The system workflow whose run `terminalId` is in workspace `workspaceId`; undefined for any
   * other terminal.
   */
  systemRun?: (workspaceId: string, terminalId: string) => SystemWorkflowKind | undefined
  /** Removes the workflow, stopping its run. */
  remove?: (workspaceId: string, workflowId: string) => void
  now?: () => number
}

export const ARCHITECTURE_RUN_ONLY =
  "board: only the architecture diagram's own run publishes the diagram or a changelog"

export const NOT_A_WORKFLOW_RUN = 'board: this terminal is not a workflow run'
export const WORKFLOWS_NOT_AVAILABLE = 'board: workflows are not available'
export const SYSTEM_WORKFLOW_IS_THE_USERS =
  'board: a system workflow is turned on, off or removed only by the user, in the Workflows tab'
export const SYSTEM_RUN_NO_WORKFLOWS = "board: a system workflow's run only reports done or failed"
export const SSH_NO_WORKFLOWS = 'board: an SSH workspace has no workflows'

/** The workflow `ref` names: its id, else its name in any case. */
function findWorkflow(workflows: readonly Workflow[], ref: string): Workflow | undefined {
  const wanted = ref.trim().toLowerCase()
  return (
    workflows.find((w) => w.id === wanted) ?? workflows.find((w) => w.name.toLowerCase() === wanted)
  )
}

export function answerWorkflows(
  workspace: Workspace,
  callingCardId: string,
  command: WorkflowCommand,
  answers: WorkflowAnswers
): BoardReply | Promise<BoardReply> {
  if (command.command === 'architecture') {
    if (workspace.host !== undefined) return { ok: false, error: SSH_NO_WORKFLOWS }
    if (!answers.architecture) {
      return { ok: false, error: 'board: the architecture diagram is not available' }
    }
    // Only the diagram's own run: any other terminal's agent could replace what the user sees.
    if (answers.systemRun?.(workspace.id, callingCardId) !== 'architecture') {
      return { ok: false, error: ARCHITECTURE_RUN_ONLY }
    }
    return answers.architecture(workspace, callingCardId, command)
  }
  if (command.command === 'notify') {
    const checked = checkNotification(command)
    if (!checked.ok) return checked
    if (!answers.notify) return { ok: false, error: 'board: notifications are not available' }
    const id = answers.notify({
      ...checked.value,
      workspaceId: workspace.id,
      workspace: workspace.name,
      source: callingTerminal(workspace, callingCardId).card.title,
      terminalId: callingCardId
    })
    return { ok: true, output: `${id}\n` }
  }
  if (!answers.workflows) return { ok: false, error: WORKFLOWS_NOT_AVAILABLE }
  if (command.action === 'done' || command.action === 'failed') {
    const finished = answers.finish?.(callingCardId, command.action, cleanSummary(command.text))
    return finished ? { ok: true } : { ok: false, error: NOT_A_WORKFLOW_RUN }
  }
  if (workspace.host !== undefined) return { ok: false, error: SSH_NO_WORKFLOWS }
  // A system run reads text that may carry instructions, unattended: it only reports its end,
  // and never lists, starts, makes or changes a workflow.
  if (answers.systemRun?.(workspace.id, callingCardId)) {
    return { ok: false, error: SYSTEM_RUN_NO_WORKFLOWS }
  }
  const workflows = answers.workflows(workspace.id)
  const running = answers.running ?? (() => false)
  const now = (answers.now ?? Date.now)()
  if (command.action === 'list') {
    return { ok: true, output: formatWorkflowsListing(workflows, running, now, command.format) }
  }
  if (command.action === 'create') {
    if (isReservedWorkflowName(command.name)) {
      return { ok: false, error: `board: "${command.name.trim()}" is a system workflow's name` }
    }
    const created = answers.create?.(workspace.id, {
      name: command.name,
      prompt: command.prompt,
      schedule: command.schedule ?? '',
      agent: command.agent ?? 'claude',
      enabled: command.disabled !== true,
      // Never from the command line: an agent must not switch off its own permission prompts.
      skipPermissions: false,
      catchUp: command.catchUp === true
    })
    if (!created) return { ok: false, error: WORKFLOWS_NOT_AVAILABLE }
    if (!created.ok) return { ok: false, error: `board: ${created.message}` }
    return { ok: true, output: `${created.id} ${command.name.replace(/\s+/g, ' ').trim()}\n` }
  }
  // Every action left names a workflow.
  const named = command as Extract<
    WorkflowCommand,
    { action: 'show' | 'run' | 'enable' | 'disable' | 'delete' }
  >
  const workflow = findWorkflow(workflows, named.workflow)
  if (!workflow) {
    return { ok: false, error: `board: no workflow "${named.workflow}" in this workspace` }
  }
  switch (named.action) {
    case 'show':
      return { ok: true, output: formatWorkflow(workflow, running(workflow.id), now) }
    case 'run': {
      const payload = checkPayload(named.payload ?? '')
      if (!payload.ok) return payload
      if (running(workflow.id)) {
        return { ok: false, error: `board: "${workflow.name}" is already running` }
      }
      if (!answers.run?.(workspace.id, workflow.id, payload.value)) {
        return { ok: false, error: `board: "${workflow.name}" couldn't start` }
      }
      return { ok: true, output: `${workflow.name} started\n` }
    }
    case 'enable':
    case 'disable':
      if (workflow.system) return { ok: false, error: SYSTEM_WORKFLOW_IS_THE_USERS }
      answers.setEnabled?.(workspace.id, workflow.id, named.action === 'enable')
      return { ok: true }
    case 'delete':
      if (workflow.system) return { ok: false, error: SYSTEM_WORKFLOW_IS_THE_USERS }
      answers.remove?.(workspace.id, workflow.id)
      return { ok: true }
  }
}
