/**
 * `board notify`, `board events` and `board event` as the renderer answers them, from any local
 * terminal: it knows the calling terminal and its workspace; what keeps the notifications and
 * runs the events is passed in. Plain TS.
 */
import type { BoardCommand } from './board-args'
import { callingTerminal } from './board-commands'
import type { BoardReply } from './board-protocol'
import { cleanSummary, formatEventsListing, type WorkspaceEvent } from './events'
import { checkNotification, type NotificationButton, type NotificationTone } from './notifications'
import type { Workspace } from './workspace-store'

export type EventCommand = Extract<BoardCommand, { command: 'notify' | 'events' | 'event' }>

export const isEventCommand = (command: BoardCommand): command is EventCommand =>
  command.command === 'notify' || command.command === 'events' || command.command === 'event'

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

export interface EventAnswers {
  /** Adds the notification to the app's list and tells the user; answers with its id. */
  notify?: (notification: PostedNotification) => string
  /** The workspace's scheduled events, in list order. */
  events?: (workspaceId: string) => readonly WorkspaceEvent[]
  /** Whether the event has a run going. */
  running?: (eventId: string) => boolean
  /** Starts a run of the event now; false when it already runs. */
  run?: (workspaceId: string, eventId: string) => boolean
  /**
   * Ends the run whose terminal is `terminalId` with the agent's result; false when the terminal
   * is no event run (or its run is over).
   */
  finish?: (terminalId: string, outcome: 'done' | 'failed', summary: string) => boolean
  now?: () => number
}

export const NOT_AN_EVENT_RUN = 'board: this terminal is not a scheduled event run'
export const EVENTS_NOT_AVAILABLE = 'board: scheduled events are not available'

/** The event `ref` names: its id, else its name in any case. */
function findEvent(events: readonly WorkspaceEvent[], ref: string): WorkspaceEvent | undefined {
  const wanted = ref.trim().toLowerCase()
  return events.find((e) => e.id === wanted) ?? events.find((e) => e.name.toLowerCase() === wanted)
}

export function answerEvents(
  workspace: Workspace,
  callingCardId: string,
  command: EventCommand,
  answers: EventAnswers
): BoardReply {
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
  if (!answers.events) return { ok: false, error: EVENTS_NOT_AVAILABLE }
  const events = answers.events(workspace.id)
  const running = answers.running ?? (() => false)
  if (command.command === 'events') {
    const now = (answers.now ?? Date.now)()
    return { ok: true, output: formatEventsListing(events, running, now, command.format) }
  }
  if (command.action === 'run') {
    const event = findEvent(events, command.name)
    if (!event) return { ok: false, error: `board: no event "${command.name}" in this workspace` }
    if (running(event.id)) return { ok: true, output: `${event.name} is already running\n` }
    if (!answers.run?.(workspace.id, event.id)) {
      return { ok: false, error: `board: "${event.name}" couldn't start` }
    }
    return { ok: true, output: `${event.name} started\n` }
  }
  const finished = answers.finish?.(callingCardId, command.action, cleanSummary(command.text))
  return finished ? { ok: true } : { ok: false, error: NOT_AN_EVENT_RUN }
}
