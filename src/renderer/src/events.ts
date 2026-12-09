import { useSyncExternalStore } from 'react'
import {
  checkEvent,
  cleanSummary,
  dueEvents,
  missedEvents,
  EVENT_TIMEOUT_MS,
  eventRunName,
  eventStartLine,
  MAX_EVENTS_PER_WORKSPACE,
  withRun,
  type EventCheck,
  type EventInput,
  type EventsFile,
  type RunOutcome,
  type WorkspaceEvent
} from '../../core/events'
import { startInBackground, wasOpened } from './background-shells'
import { closeCard } from './card-actions'
import { cardTerminals } from './card-terminals'
import { postNotification } from './notifications'
import { workspaceStore } from './store'

/**
 * A workspace's scheduled events and their runs. The events are kept in main's
 * `bikube-events.json` (this machine's); the schedule is followed here, in the main window's
 * page: at main's tick every 10 s each enabled event of a local workspace that came due since the last look
 * starts a run, unless one is still going. A run is a temporary terminal started in the
 * background, typing the agent's start line; it ends when the agent runs `board event done` or
 * `failed`, when its turn ends (Claude Code's Stop hook sets `waiting`), when its terminal ends,
 * or after an hour. A run that failed or timed out, or that asks something, notifies the user.
 */

/** How long after launch missed runs are made up, once the app has settled. */
const CATCH_UP_DELAY_MS = 2000
/** How long after a run reported its end its terminal is closed, so `board` gets its answer. */
const CLOSE_DELAY_MS = 1500

export interface ActiveRun {
  eventId: string
  workspaceId: string
  /** The run's terminal. */
  shellId: string
  startedAt: number
  /** It asked something: the user was told once. */
  asked?: true
}

let file: EventsFile = { version: 1, workspaces: {} }
/** The runs going now, by event id. */
let runs: ReadonlyMap<string, ActiveRun> = new Map()
let lastTick = Date.now()
let quitting = false
let started = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const NONE: readonly WorkspaceEvent[] = []

function setEvents(workspaceId: string, events: readonly WorkspaceEvent[]): void {
  const workspaces = { ...file.workspaces }
  if (events.length > 0) workspaces[workspaceId] = [...events]
  else delete workspaces[workspaceId]
  file = { version: 1, lastSeen: Date.now(), workspaces }
  window.bikube.events.save(file)
  emit()
}

function setRuns(next: Map<string, ActiveRun>): void {
  runs = next
  emit()
}

/** Reads the saved events; called once, before the first render. */
export async function loadEvents(): Promise<void> {
  try {
    file = await window.bikube.events.read()
  } catch {
    file = { version: 1, workspaces: {} }
  }
  lastTick = Date.now()
}

/** The workspace's events, in list order. */
export const workspaceEvents = (workspaceId: string): readonly WorkspaceEvent[] =>
  file.workspaces[workspaceId] ?? NONE

export function useWorkspaceEvents(workspaceId: string): readonly WorkspaceEvent[] {
  return useSyncExternalStore(subscribe, () => workspaceEvents(workspaceId))
}

/** The runs going now, by event id. */
export function useActiveRuns(): ReadonlyMap<string, ActiveRun> {
  return useSyncExternalStore(subscribe, () => runs)
}

export const isEventRunning = (eventId: string): boolean => runs.has(eventId)

const findEvent = (workspaceId: string, eventId: string): WorkspaceEvent | undefined =>
  workspaceEvents(workspaceId).find((e) => e.id === eventId)

/** Creates the event (`eventId` null) or saves an edit; the refusal names the field. */
export function saveEvent(
  workspaceId: string,
  eventId: string | null,
  input: EventInput
): EventCheck {
  const events = workspaceEvents(workspaceId)
  const others = events.filter((e) => e.id !== eventId).map((e) => e.name)
  const checked = checkEvent(input, others)
  if (!checked.ok) return checked
  const { skipPermissions, catchUp, ...rest } = checked.value
  const fields = {
    ...rest,
    ...(skipPermissions && { skipPermissions: true as const }),
    ...(catchUp && { catchUp: true as const })
  }
  if (eventId === null) {
    if (events.length >= MAX_EVENTS_PER_WORKSPACE) {
      return {
        ok: false,
        field: 'name',
        message: `A workspace has at most ${MAX_EVENTS_PER_WORKSPACE} events`
      }
    }
    const event: WorkspaceEvent = {
      id: crypto.randomUUID(),
      ...fields,
      createdAt: Date.now(),
      runs: []
    }
    setEvents(workspaceId, [...events, event])
    return checked
  }
  setEvents(
    workspaceId,
    events.map((e) =>
      e.id === eventId ? { id: e.id, ...fields, createdAt: e.createdAt, runs: e.runs } : e
    )
  )
  return checked
}

export function setEventEnabled(workspaceId: string, eventId: string, enabled: boolean): void {
  setEvents(
    workspaceId,
    workspaceEvents(workspaceId).map((e) => (e.id === eventId ? { ...e, enabled } : e))
  )
}

/** Deletes the event, stopping its run. */
export function deleteEvent(workspaceId: string, eventId: string): void {
  stopEventRun(eventId)
  setEvents(
    workspaceId,
    workspaceEvents(workspaceId).filter((e) => e.id !== eventId)
  )
}

const localWorkspace = (
  workspaceId: string
): { id: string; name: string; host?: string } | undefined => {
  const workspace = workspaceStore.getState().workspaces.find((w) => w.id === workspaceId)
  return workspace && workspace.host === undefined ? workspace : undefined
}

/** Keeps the run as the event's latest and tells the user of a failure. */
function record(run: ActiveRun, outcome: RunOutcome, summary: string, endedAt = Date.now()): void {
  const event = findEvent(run.workspaceId, run.eventId)
  if (!event) return
  const text = cleanSummary(summary)
  setEvents(
    run.workspaceId,
    workspaceEvents(run.workspaceId).map((e) =>
      e.id === event.id
        ? withRun(e, { startedAt: run.startedAt, endedAt, outcome, ...(text && { summary: text }) })
        : e
    )
  )
  if (outcome !== 'failed' && outcome !== 'timeout') return
  const workspace = workspaceStore.getState().workspaces.find((w) => w.id === run.workspaceId)
  postNotification({
    title: outcome === 'timeout' ? `Event timed out: ${event.name}` : `Event failed: ${event.name}`,
    body:
      text ||
      (outcome === 'timeout'
        ? 'The run was stopped after an hour without finishing.'
        : 'The run ended without a result.'),
    tone: 'error',
    workspaceId: run.workspaceId,
    workspace: workspace?.name ?? '',
    source: event.name
  })
}

/**
 * Ends the event's run with `outcome`: recorded, and its terminal closed shortly after, unless
 * the user opened it (then it stays as a terminal of theirs). `force` closes it either way.
 */
function finish(eventId: string, outcome: RunOutcome, summary: string, force = false): void {
  const run = runs.get(eventId)
  if (!run) return
  const next = new Map(runs)
  next.delete(eventId)
  setRuns(next)
  record(run, outcome, summary)
  if (force || !wasOpened(run.shellId)) {
    setTimeout(() => closeCard(run.shellId), force ? 0 : CLOSE_DELAY_MS)
  }
}

/**
 * Starts a run of the event now, whether or not it is enabled: false when it already runs, its
 * workspace is gone or over SSH, or its terminal couldn't be added.
 */
export function runEventNow(workspaceId: string, eventId: string): boolean {
  const event = findEvent(workspaceId, eventId)
  if (!event || runs.has(eventId) || !localWorkspace(workspaceId) || quitting) return false
  const startedAt = Date.now()
  const base = eventStartLine(event, crypto.randomUUID())
  // The agent gone without reporting (not installed, crashed, /exit) still ends the run.
  const line =
    base &&
    `${base} && "$BIKUBE_BIN/board" event done >/dev/null 2>&1 || "$BIKUBE_BIN/board" event failed 'The agent could not start or exited with an error' >/dev/null 2>&1`
  // An earlier run's terminal the user opened may still hold the name.
  const taken = new Set(
    workspaceStore
      .getState()
      .workspaces.find((w) => w.id === workspaceId)
      ?.shells.map((s) => s.name)
  )
  let name = eventRunName(event)
  for (let n = 2; taken.has(name); n++) name = `${eventRunName(event)} (${n})`
  const added =
    line === null
      ? null
      : workspaceStore.createTemporaryShell(workspaceId, line, { name, event: event.id })
  if (!added || !added.ok) {
    record(
      { eventId, workspaceId, shellId: '', startedAt },
      'failed',
      "Couldn't start its terminal"
    )
    return false
  }
  setRuns(new Map(runs).set(eventId, { eventId, workspaceId, shellId: added.value.id, startedAt }))
  startInBackground(workspaceId, added.value.id)
  return true
}

/** Stops the event's run, if any: recorded as stopped. */
export function stopEventRun(eventId: string): void {
  finish(eventId, 'stopped', 'Stopped by you', true)
}

const runOfTerminal = (terminalId: string): ActiveRun | undefined =>
  [...runs.values()].find((run) => run.shellId === terminalId)

/** `board event done|failed` from a run's terminal: false when `terminalId` is no run going. */
export function finishRunFromBoard(
  terminalId: string,
  outcome: 'done' | 'failed',
  summary: string
): boolean {
  const run = runOfTerminal(terminalId)
  if (!run) return false
  // The line after the agent's own start line reports with no text: the agent's status says more.
  const text = summary || cardTerminals().status(terminalId)?.agentStatus || ''
  finish(run.eventId, outcome, text)
  return true
}

/** The event whose run `terminalId` is, for its `board guide`; undefined for any other terminal. */
export function eventRunOf(
  terminalId: string
): { event: WorkspaceEvent; startedAt: string } | undefined {
  const run = runOfTerminal(terminalId)
  const event = run && findEvent(run.workspaceId, run.eventId)
  if (!run || !event) return undefined
  return { event, startedAt: new Date(run.startedAt).toString() }
}

function tick(): void {
  if (quitting) return
  const now = Date.now()
  for (const workspace of workspaceStore.getState().workspaces) {
    if (workspace.host !== undefined) continue
    for (const event of dueEvents(workspaceEvents(workspace.id), lastTick, now)) {
      runEventNow(workspace.id, event.id)
    }
  }
  lastTick = now
  for (const run of [...runs.values()]) {
    if (now - run.startedAt > EVENT_TIMEOUT_MS) finish(run.eventId, 'timeout', '', true)
  }
}

/** Follows the schedule and every run's terminal; called once, before the first render. */
export function startEventScheduler(): void {
  if (started) return
  started = true
  window.bikube.app.onQuitting(() => {
    quitting = true
    // Until when the schedule was followed, for the next launch's missed runs.
    window.bikube.events.save({ ...file, lastSeen: Date.now() })
  })
  // Runs missed while Bikube was closed, for the events set to catch up: once each, shortly
  // after launch. The file's `lastSeen` is the last run of the app's until the first save here.
  const launchedAt = Date.now()
  const lastSeen = file.lastSeen
  setTimeout(() => {
    for (const workspace of workspaceStore.getState().workspaces) {
      if (workspace.host !== undefined) continue
      for (const event of missedEvents(workspaceEvents(workspace.id), lastSeen, launchedAt)) {
        runEventNow(workspace.id, event.id)
      }
    }
  }, CATCH_UP_DELAY_MS)
  // Main's clock, since a hidden window's own timers are throttled to once a minute.
  window.bikube.events.onTick(tick)
  const terminals = cardTerminals()
  terminals.onActivity((terminalId, activity) => {
    const run = runOfTerminal(terminalId)
    if (!run) return
    // Its turn ended without `board event done`: the run is over, its status the result.
    if (activity === 'waiting') {
      finish(run.eventId, 'done', terminals.status(terminalId)?.agentStatus ?? '')
      return
    }
    if (activity !== 'question' || run.asked) return
    setRuns(new Map(runs).set(run.eventId, { ...run, asked: true }))
    const event = findEvent(run.workspaceId, run.eventId)
    const workspace = workspaceStore.getState().workspaces.find((w) => w.id === run.workspaceId)
    if (!event) return
    postNotification({
      title: `Event needs your answer: ${event.name}`,
      body: 'Its agent asks something (a question or a permission) and waits. Open its terminal to answer.',
      tone: 'warning',
      workspaceId: run.workspaceId,
      workspace: workspace?.name ?? '',
      source: event.name,
      terminalId
    })
  })
  terminals.onEnded((terminalId) => {
    const run = runOfTerminal(terminalId)
    if (!run || quitting) return
    const next = new Map(runs)
    next.delete(run.eventId)
    setRuns(next)
    const state = terminals.runState(terminalId)
    if (state?.kind === 'failed') record(run, 'failed', `Couldn't start: ${state.reason}`)
    else record(run, 'stopped', 'Its terminal ended before the agent reported a result')
  })
  // A deleted workspace's events go with it, their runs stopped.
  let known = new Set(workspaceStore.getState().workspaces.map((w) => w.id))
  workspaceStore.subscribe(() => {
    const now = new Set(workspaceStore.getState().workspaces.map((w) => w.id))
    for (const id of known) {
      if (now.has(id) || !file.workspaces[id]) continue
      for (const event of workspaceEvents(id)) stopEventRun(event.id)
      setEvents(id, [])
    }
    known = now
  })
}
