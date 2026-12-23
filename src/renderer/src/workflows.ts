import { useSyncExternalStore } from 'react'
import {
  checkWorkflow,
  cleanSummary,
  dueWorkflows,
  missedWorkflows,
  WORKFLOW_TIMEOUT_MS,
  workflowRunName,
  workflowStartLine,
  MAX_WORKFLOWS_PER_WORKSPACE,
  withRun,
  type WorkflowCheck,
  type WorkflowInput,
  type WorkflowsFile,
  type RunOutcome,
  type Workflow
} from '../../core/workflows'
import { folderKey, isBranchName, isStale } from '../../core/architecture'
import {
  isReservedWorkflowName,
  SYSTEM_WORKFLOWS,
  architectureRunState,
  systemClaudeStart,
  systemWorkflowPrompt,
  type ArchitectureRunPaths,
  type SystemWorkflowKind
} from '../../core/system-workflows'
import type { ArchitectureInfo, ArchitecturePrepared } from '../../shared/api'
import { startInBackground, wasOpened } from './background-shells'
import { closeCard } from './card-actions'
import { cardTerminals, onQuitSave } from './card-terminals'
import { postNotification } from './notifications'
import { workspaceStore } from './store'

/**
 * A workspace's workflows and their runs. The workflows are kept in main's
 * `bikube-workflows.json` (this machine's); the schedule is followed here, in the main window's
 * page: at main's tick every 10 s each enabled workflow of a local workspace that came due since the last look
 * starts a run, unless one is still going. A run is a temporary terminal started in the
 * background, typing the agent's start line; it ends when the agent runs `board workflow done` or
 * `failed`, when its turn ends (Claude Code's Stop hook sets `waiting`), when its terminal ends,
 * or after an hour. A run that failed or timed out, or that asks something, notifies the user.
 */

/** How long after launch missed runs are made up, once the app has settled. */
const CATCH_UP_DELAY_MS = 2000
/** How long after a run reported its end its terminal is closed, so `board` gets its answer. */
const CLOSE_DELAY_MS = 1500

export interface ActiveRun {
  workflowId: string
  workspaceId: string
  /** The run's terminal. */
  shellId: string
  startedAt: number
  /** What this run was started with (`bikube workflow run <w> <payload>`); '' for none. */
  payload: string
  /** It asked something: the user was told once. */
  asked?: true
  /** A system run: where it reads the project and where its diagram stands, for its guide. */
  system?: { project: string; state: string }
}

let file: WorkflowsFile = { version: 1, workspaces: {} }
/** Where the architecture diagrams and the bundled Archify are; null until read (or on failure). */
let architectureInfo: ArchitectureInfo | null = null
/** The runs going now, by workflow id. */
let runs: ReadonlyMap<string, ActiveRun> = new Map()
let lastTick = Date.now()
let quitting = false
/** The id `saveWorkflow` gave the last workflow it created. */
let lastCreated = ''
let started = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const NONE: readonly Workflow[] = []

function setWorkflows(workspaceId: string, workflows: readonly Workflow[]): void {
  const workspaces = { ...file.workspaces }
  if (workflows.length > 0) workspaces[workspaceId] = [...workflows]
  else delete workspaces[workspaceId]
  file = { version: 1, lastSeen: Date.now(), workspaces }
  window.bikube.workflows.save(file)
  emit()
}

function setRuns(next: Map<string, ActiveRun>): void {
  runs = next
  emit()
}

/** Reads the saved workflows; called once, before the first render. */
export async function loadWorkflows(): Promise<void> {
  try {
    file = await window.bikube.workflows.read()
  } catch {
    file = { version: 1, workspaces: {} }
  }
  architectureInfo = await window.bikube.architecture.info().catch(() => null)
  lastTick = Date.now()
}

/** The workspace's workflows, in list order. */
export const workspaceWorkflows = (workspaceId: string): readonly Workflow[] =>
  file.workspaces[workspaceId] ?? NONE

export function useWorkflows(workspaceId: string): readonly Workflow[] {
  return useSyncExternalStore(subscribe, () => workspaceWorkflows(workspaceId))
}

/** The runs going now, by workflow id. */
export function useActiveRuns(): ReadonlyMap<string, ActiveRun> {
  return useSyncExternalStore(subscribe, () => runs)
}

export const isWorkflowRunning = (workflowId: string): boolean => runs.has(workflowId)

const findWorkflow = (workspaceId: string, workflowId: string): Workflow | undefined =>
  workspaceWorkflows(workspaceId).find((e) => e.id === workflowId)

/** Creates the workflow (`workflowId` null) or saves an edit; the refusal names the field. */
export function saveWorkflow(
  workspaceId: string,
  workflowId: string | null,
  input: WorkflowInput
): WorkflowCheck {
  const workflows = workspaceWorkflows(workspaceId)
  const others = workflows.filter((e) => e.id !== workflowId).map((e) => e.name)
  const editing = workflows.find((e) => e.id === workflowId)
  // A system workflow keeps its kind's name, prompt and agent: only when it runs is the user's.
  const system = editing?.system ? SYSTEM_WORKFLOWS[editing.system] : null
  if (system) {
    input = {
      ...input,
      name: system.name,
      prompt: system.prompt,
      agent: 'claude',
      skipPermissions: false
    }
  } else if (isReservedWorkflowName(input.name)) {
    return { ok: false, field: 'name', message: 'This name is a system workflow’s' }
  }
  const checked = checkWorkflow(input, others)
  if (!checked.ok) return checked
  const { skipPermissions, catchUp, ...rest } = checked.value
  const fields = {
    ...rest,
    ...(skipPermissions && { skipPermissions: true as const }),
    ...(catchUp && { catchUp: true as const })
  }
  if (workflowId === null) {
    if (workflows.length >= MAX_WORKFLOWS_PER_WORKSPACE) {
      return {
        ok: false,
        field: 'name',
        message: `A workspace has at most ${MAX_WORKFLOWS_PER_WORKSPACE} workflows`
      }
    }
    const workflow: Workflow = {
      id: crypto.randomUUID(),
      ...fields,
      createdAt: Date.now(),
      runs: []
    }
    setWorkflows(workspaceId, [...workflows, workflow])
    lastCreated = workflow.id
    return checked
  }
  setWorkflows(
    workspaceId,
    workflows.map((e) =>
      e.id === workflowId
        ? {
            id: e.id,
            ...fields,
            ...(e.system && { system: e.system }),
            ...(e.system && isBranchName(input.branch) && { branch: input.branch }),
            createdAt: e.createdAt,
            runs: e.runs
          }
        : e
    )
  )
  return checked
}

/** `bikube workflow create`: a new workflow, answered with its id. */
export function createWorkflow(
  workspaceId: string,
  input: WorkflowInput
): { ok: true; id: string } | Extract<WorkflowCheck, { ok: false }> {
  const saved = saveWorkflow(workspaceId, null, input)
  return saved.ok ? { ok: true, id: lastCreated } : saved
}

/** The workspace's system workflow of `kind`, if the user ever asked for it. */
export const systemWorkflow = (
  workspaceId: string,
  kind: SystemWorkflowKind
): Workflow | undefined => workspaceWorkflows(workspaceId).find((e) => e.system === kind)

/**
 * Makes the workspace's system workflow of `kind`, on the user's yes only: first in the list,
 * on, with its kind's schedule. Answers with it (the one already there, if any); undefined for an
 * SSH or unknown workspace.
 */
export function createSystemWorkflow(
  workspaceId: string,
  kind: SystemWorkflowKind
): Workflow | undefined {
  const existing = systemWorkflow(workspaceId, kind)
  if (existing) return existing
  if (!localWorkspace(workspaceId)) return undefined
  const def = SYSTEM_WORKFLOWS[kind]
  const workflow: Workflow = {
    id: crypto.randomUUID(),
    name: def.name,
    prompt: def.prompt,
    schedule: def.schedule,
    agent: 'claude',
    enabled: true,
    catchUp: true,
    system: kind,
    createdAt: Date.now(),
    runs: []
  }
  // A user's workflow that took the name first gives it up.
  const others = workspaceWorkflows(workspaceId).map((e) =>
    e.name.toLowerCase() === def.name.toLowerCase() ? { ...e, name: `${e.name} (mine)` } : e
  )
  setWorkflows(workspaceId, [workflow, ...others])
  return workflow
}

/** Where a run of the workspace's architecture workflow works; null when it can't be known. */
function runPaths(workspaceId: string): ArchitectureRunPaths | null {
  const workspace = workspaceStore.getState().workspaces.find((w) => w.id === workspaceId)
  if (!architectureInfo || !workspace) return null
  return {
    work: `${architectureInfo.root}/${folderKey(workspaceId)}/work`,
    archify: architectureInfo.archify,
    folder: workspace.directory
  }
}

export function setWorkflowEnabled(
  workspaceId: string,
  workflowId: string,
  enabled: boolean
): void {
  setWorkflows(
    workspaceId,
    workspaceWorkflows(workspaceId).map((e) => (e.id === workflowId ? { ...e, enabled } : e))
  )
}

/** Deletes the workflow, stopping its run. */
export function deleteWorkflow(workspaceId: string, workflowId: string): void {
  stopWorkflowRun(workflowId)
  setWorkflows(
    workspaceId,
    workspaceWorkflows(workspaceId).filter((e) => e.id !== workflowId)
  )
}

const localWorkspace = (
  workspaceId: string
): { id: string; name: string; host?: string } | undefined => {
  const workspace = workspaceStore.getState().workspaces.find((w) => w.id === workspaceId)
  return workspace && workspace.host === undefined ? workspace : undefined
}

/** Keeps the run as the workflow's latest and tells the user of a failure. */
function record(run: ActiveRun, outcome: RunOutcome, summary: string, endedAt = Date.now()): void {
  const workflow = findWorkflow(run.workspaceId, run.workflowId)
  if (!workflow) return
  const text = cleanSummary(summary)
  setWorkflows(
    run.workspaceId,
    workspaceWorkflows(run.workspaceId).map((e) =>
      e.id === workflow.id
        ? withRun(e, { startedAt: run.startedAt, endedAt, outcome, ...(text && { summary: text }) })
        : e
    )
  )
  if (outcome !== 'failed' && outcome !== 'timeout') return
  const workspace = workspaceStore.getState().workspaces.find((w) => w.id === run.workspaceId)
  postNotification({
    title:
      outcome === 'timeout'
        ? `Workflow timed out: ${workflow.name}`
        : `Workflow failed: ${workflow.name}`,
    body:
      text ||
      (outcome === 'timeout'
        ? 'The run was stopped after an hour without finishing.'
        : 'The run ended without a result.'),
    tone: 'error',
    workspaceId: run.workspaceId,
    workspace: workspace?.name ?? '',
    source: workflow.name
  })
}

/**
 * Ends the workflow's run with `outcome`: recorded, and its terminal closed shortly after, unless
 * the user opened it (then it stays as a terminal of theirs). `force` closes it either way.
 */
function finish(workflowId: string, outcome: RunOutcome, summary: string, force = false): void {
  const run = runs.get(workflowId)
  if (!run) return
  const next = new Map(runs)
  next.delete(workflowId)
  setRuns(next)
  record(run, outcome, summary)
  if (run.shellId && (force || !wasOpened(run.shellId))) {
    setTimeout(() => closeCard(run.shellId), force ? 0 : CLOSE_DELAY_MS)
  }
}

/**
 * Starts a run of the workflow now, whether or not it is enabled, with `payload` for this run's
 * agent ('' for none): false when it already runs, its workspace is gone or over SSH, or its
 * terminal couldn't be added.
 */
export function runWorkflowNow(workspaceId: string, workflowId: string, payload = ''): boolean {
  const workflow = findWorkflow(workspaceId, workflowId)
  if (!workflow || runs.has(workflowId) || !localWorkspace(workspaceId) || quitting) return false
  if (!workflow.system) return startRun(workspaceId, workflow, payload)
  // A system run first gets its work folder and settings file from main: the run shows as going
  // meanwhile.
  const kind = workflow.system
  const paths = runPaths(workspaceId)
  const startedAt = Date.now()
  if (!paths) {
    record(
      { workflowId, workspaceId, shellId: '', startedAt, payload },
      'failed',
      "Couldn't find Bikube's Archify or its data folder"
    )
    return false
  }
  setRuns(
    new Map(runs).set(workflowId, { workflowId, workspaceId, shellId: '', startedAt, payload })
  )
  void window.bikube.architecture
    .prepare(workspaceId, paths.folder, workflow.branch)
    .catch((): ArchitecturePrepared => ({ ok: false, error: 'No answer from Bikube' }))
    .then((prepared) => {
      // Stopped, or its workflow removed, while main prepared.
      if (runs.get(workflowId)?.startedAt !== startedAt) return
      const next = new Map(runs)
      next.delete(workflowId)
      runs = next
      const current = findWorkflow(workspaceId, workflowId)
      const ended = (outcome: RunOutcome, summary: string): void => {
        emit()
        if (current) {
          record({ workflowId, workspaceId, shellId: '', startedAt, payload }, outcome, summary)
        }
      }
      if (!prepared.ok) return ended('failed', prepared.error)
      const { run } = prepared
      // Nothing changed since the diagram was drawn: no agent is started for an update.
      if (!payload && run.base && run.changedFiles === 0) {
        return ended(
          'done',
          `Up to date: nothing changed since ${(run.base.commit ?? '').slice(0, 10) || 'the diagram was drawn'}`
        )
      }
      const start = systemClaudeStart(kind, prepared.settings, paths.archify)
      if (!start || !current) return ended('failed', "Couldn't prepare its work folder")
      const system = {
        project: run.project,
        // Its own checkout of the default branch, or (outside git) the folder as it is.
        state: architectureRunState({ ...run, chosenBranch: run.project !== paths.folder })
      }
      if (!startRun(workspaceId, current, payload, start, system)) emit()
    })
  return true
}

/** Adds the run's terminal and starts it in the background; false when it couldn't. */
function startRun(
  workspaceId: string,
  workflow: Workflow,
  payload: string,
  system?: { settings: string; args: string },
  /** A system run's project folder and where its diagram stands. */
  context?: { project: string; state: string }
): boolean {
  const workflowId = workflow.id
  if (quitting) return false
  const startedAt = Date.now()
  const base = workflowStartLine(workflow, crypto.randomUUID(), system)
  // The agent gone without reporting (not installed, crashed, /exit) still ends the run.
  const line =
    base &&
    `${base} && "$BIKUBE_BIN/board" workflow done >/dev/null 2>&1 || "$BIKUBE_BIN/board" workflow failed 'The agent could not start or exited with an error' >/dev/null 2>&1`
  // An earlier run's terminal the user opened may still hold the name.
  const taken = new Set(
    workspaceStore
      .getState()
      .workspaces.find((w) => w.id === workspaceId)
      ?.shells.map((s) => s.name)
  )
  let name = workflowRunName(workflow)
  for (let n = 2; taken.has(name); n++) name = `${workflowRunName(workflow)} (${n})`
  const added =
    line === null
      ? null
      : workspaceStore.createTemporaryShell(workspaceId, line, { name, workflow: workflow.id })
  if (!added || !added.ok) {
    record(
      { workflowId, workspaceId, shellId: '', startedAt, payload },
      'failed',
      "Couldn't start its terminal"
    )
    return false
  }
  setRuns(
    new Map(runs).set(workflowId, {
      workflowId,
      workspaceId,
      shellId: added.value.id,
      startedAt,
      payload,
      ...(context && { system: context })
    })
  )
  startInBackground(workspaceId, added.value.id)
  return true
}

/** Stops the workflow's run, if any: recorded as stopped. */
export function stopWorkflowRun(workflowId: string): void {
  finish(workflowId, 'stopped', 'Stopped by you', true)
}

const runOfTerminal = (terminalId: string): ActiveRun | undefined =>
  terminalId ? [...runs.values()].find((run) => run.shellId === terminalId) : undefined

/** `board workflow done|failed` from a run's terminal: false when `terminalId` is no run going. */
export function finishRunFromBoard(
  terminalId: string,
  outcome: 'done' | 'failed',
  summary: string
): boolean {
  const run = runOfTerminal(terminalId)
  if (!run) return false
  // The line after the agent's own start line reports with no text: the agent's status says more.
  const text = summary || cardTerminals().status(terminalId)?.agentStatus || ''
  finish(run.workflowId, outcome, text)
  return true
}

/** The system workflow whose run `terminalId` is in `workspaceId`; undefined for any other terminal. */
export function systemRunOf(
  workspaceId: string,
  terminalId: string
): SystemWorkflowKind | undefined {
  const run = runOfTerminal(terminalId)
  if (!run || run.workspaceId !== workspaceId) return undefined
  return findWorkflow(run.workspaceId, run.workflowId)?.system
}

/** The workflow whose run `terminalId` is, for its `board guide`; undefined for any other terminal. */
export function workflowRunOf(
  terminalId: string
): { workflow: Workflow; startedAt: string; payload: string } | undefined {
  const run = runOfTerminal(terminalId)
  const workflow = run && findWorkflow(run.workspaceId, run.workflowId)
  if (!run || !workflow) return undefined
  const startedAt = new Date(run.startedAt).toString()
  // A system workflow's prompt names this run's folders.
  const paths = workflow.system ? runPaths(run.workspaceId) : null
  if (workflow.system && paths) {
    const prompt = systemWorkflowPrompt(
      workflow.system,
      { ...paths, folder: run.system?.project ?? paths.folder },
      run.system?.state
    )
    return { workflow: { ...workflow, prompt }, startedAt, payload: run.payload }
  }
  return { workflow, startedAt, payload: run.payload }
}

/**
 * A scheduled run: the architecture workflow's only when the code moved since the diagram (or
 * there is none yet), so a quiet project costs nothing.
 */
function runWhenDue(workspaceId: string, folder: string, workflow: Workflow): void {
  if (workflow.system !== 'architecture') {
    runWorkflowNow(workspaceId, workflow.id)
    return
  }
  void window.bikube.architecture
    .status(workspaceId, folder, workflow.branch)
    .then((status) => {
      if (isStale(status, Date.now())) runWorkflowNow(workspaceId, workflow.id)
    })
    .catch(() => {})
}

function tick(): void {
  if (quitting) return
  const now = Date.now()
  for (const workspace of workspaceStore.getState().workspaces) {
    if (workspace.host !== undefined) continue
    for (const workflow of dueWorkflows(workspaceWorkflows(workspace.id), lastTick, now)) {
      runWhenDue(workspace.id, workspace.directory, workflow)
    }
  }
  lastTick = now
  for (const run of [...runs.values()]) {
    if (now - run.startedAt > WORKFLOW_TIMEOUT_MS) finish(run.workflowId, 'timeout', '', true)
  }
}

/** Follows the schedule and every run's terminal; called once, before the first render. */
export function startWorkflowScheduler(): void {
  if (started) return
  started = true
  window.bikube.app.onQuitting(() => {
    quitting = true
  })
  // Until when the schedule was followed, for the next launch's missed runs: sent with the other
  // quit saves, before main is told they are done.
  onQuitSave(() => window.bikube.workflows.save({ ...file, lastSeen: Date.now() }))
  // Runs missed while Bikube was closed, for the workflows set to catch up: once each, shortly
  // after launch. The file's `lastSeen` is the last run of the app's until the first save here.
  const launchedAt = Date.now()
  const lastSeen = file.lastSeen
  setTimeout(() => {
    for (const workspace of workspaceStore.getState().workspaces) {
      if (workspace.host !== undefined) continue
      for (const workflow of missedWorkflows(
        workspaceWorkflows(workspace.id),
        lastSeen,
        launchedAt
      )) {
        runWhenDue(workspace.id, workspace.directory, workflow)
      }
    }
  }, CATCH_UP_DELAY_MS)
  // Main's clock, since a hidden window's own timers are throttled to once a minute.
  window.bikube.workflows.onTick(tick)
  const terminals = cardTerminals()
  terminals.onActivity((terminalId, activity) => {
    const run = runOfTerminal(terminalId)
    if (!run) return
    // Its turn ended without `board workflow done`: the run is over, its status the result.
    if (activity === 'waiting') {
      finish(run.workflowId, 'done', terminals.status(terminalId)?.agentStatus ?? '')
      return
    }
    if (activity !== 'question' || run.asked) return
    setRuns(new Map(runs).set(run.workflowId, { ...run, asked: true }))
    const workflow = findWorkflow(run.workspaceId, run.workflowId)
    const workspace = workspaceStore.getState().workspaces.find((w) => w.id === run.workspaceId)
    if (!workflow) return
    postNotification({
      title: `Workflow needs your answer: ${workflow.name}`,
      body: 'Its agent asks something (a question or a permission) and waits. Open its terminal to answer.',
      tone: 'warning',
      workspaceId: run.workspaceId,
      workspace: workspace?.name ?? '',
      source: workflow.name,
      terminalId
    })
  })
  terminals.onEnded((terminalId) => {
    const run = runOfTerminal(terminalId)
    if (!run || quitting) return
    const next = new Map(runs)
    next.delete(run.workflowId)
    setRuns(next)
    const state = terminals.runState(terminalId)
    if (state?.kind === 'failed') record(run, 'failed', `Couldn't start: ${state.reason}`)
    else record(run, 'stopped', 'Its terminal ended before the agent reported a result')
  })
  // A deleted workspace's workflows go with it, their runs stopped.
  let known = new Set(workspaceStore.getState().workspaces.map((w) => w.id))
  workspaceStore.subscribe(() => {
    const now = new Set(workspaceStore.getState().workspaces.map((w) => w.id))
    for (const id of known) {
      if (now.has(id) || !file.workspaces[id]) continue
      for (const workflow of workspaceWorkflows(id)) stopWorkflowRun(workflow.id)
      setWorkflows(id, [])
    }
    known = now
  })
}
