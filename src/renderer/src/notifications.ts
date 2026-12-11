import { useSyncExternalStore } from 'react'
import type { PostedNotification } from '../../core/workflow-answer'
import {
  addNotification,
  type AppNotification,
  type NotificationButton,
  type NotificationTone
} from '../../core/notifications'
import { parseBoardAction } from '../../core/board-action'
import { orchestratorId } from '../../core/orchestrator'
import { triggerStatus, triggerStatusLabel } from '../../core/trigger-status'
import { startInBackground } from './background-shells'
import { playTone } from './bell'
import { answerLocally } from './board-requests'
import { startCard } from './card-actions'
import { cardTerminals } from './card-terminals'
import { settingsStore } from './settings'
import { workspaceStore } from './store'
import { anyWindowFocused } from './window-focus'

/**
 * The app's notifications (the title bar's bell): what agents post with `board notify` and what
 * Bikube reports about workflows, newest first, kept in main's
 * `bikube-notifications.json`. A button runs its command in a new background terminal of the
 * notification's workspace; which terminal each started is kept for the run of the app.
 */

let list: readonly AppNotification[] = []
/** Whether the bell's panel shows. */
let panelOpen = false
/** The terminal each clicked button started: `<notification id>:<button index>` → shell id. */
let started: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function set(next: readonly AppNotification[]): void {
  list = next
  window.bikube.notifications.save({ version: 1, notifications: [...next] })
  emit()
}

/** Reads the saved notifications; called once, before the first render. */
export async function loadNotifications(): Promise<void> {
  try {
    list = (await window.bikube.notifications.read()).notifications
  } catch {
    list = []
  }
}

export const notifications = (): readonly AppNotification[] => list

export function useNotifications(): readonly AppNotification[] {
  return useSyncExternalStore(subscribe, notifications)
}

export function useNotificationPanel(): boolean {
  return useSyncExternalStore(subscribe, () => panelOpen)
}

export function setNotificationPanel(open: boolean): void {
  if (panelOpen === open) return
  panelOpen = open
  emit()
}

/** The terminals the notifications' buttons started, by `<notification id>:<button index>`. */
export function useStartedButtons(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, () => started)
}

export interface NewNotification {
  title: string
  body?: string
  tone?: NotificationTone
  buttons?: NotificationButton[]
  workspaceId: string
  workspace: string
  source?: string
  terminalId?: string
}

/**
 * Adds a notification and tells the user: the bell's badge, and (with Notifications on) a system
 * notification whose click brings Bikube forward with the panel open, unless the panel already
 * shows in a focused window. Answers with its id.
 */
export function postNotification(input: NewNotification | PostedNotification): string {
  const id = crypto.randomUUID()
  const seen = panelOpen && anyWindowFocused()
  set(
    addNotification(list, {
      id,
      title: input.title,
      body: input.body ?? '',
      workspaceId: input.workspaceId,
      workspace: input.workspace,
      ...(input.source && { source: input.source }),
      tone: input.tone ?? 'info',
      at: Date.now(),
      read: false,
      buttons: [...(input.buttons ?? [])],
      ...(input.terminalId !== undefined && { terminalId: input.terminalId })
    })
  )
  const settings = settingsStore.get()
  if (!settings.notifications || seen) return id
  try {
    const body = [input.body, input.workspace].filter(Boolean).join('\n')
    const system = new Notification(input.title, { body, silent: true, tag: id })
    system.onclick = () => {
      window.bikube.app.focus()
      setNotificationPanel(true)
    }
  } catch {
    // System notifications unavailable: the bell still shows it.
  }
  if (settings.notificationSound) playTone(660, 0.18)
  window.bikube.app.requestAttention()
  return id
}

export function markAllRead(): void {
  if (list.every((n) => n.read)) return
  set(list.map((n) => (n.read ? n : { ...n, read: true })))
}

export function removeNotification(id: string): void {
  set(list.filter((n) => n.id !== id))
}

export function clearNotifications(): void {
  if (list.length > 0) set([])
}

const isRunning = (id: string): boolean => cardTerminals().runState(id)?.kind === 'running'

/** How a button's last click ended, for the run of the app. */
export type ButtonResult = { kind: 'done'; line: string } | { kind: 'failed'; line: string }

/** Each button's last result, by `<notification id>:<button index>`. */
let results: ReadonlyMap<string, ButtonResult> = new Map()

export function useButtonResults(): ReadonlyMap<string, ButtonResult> {
  return useSyncExternalStore(subscribe, () => results)
}

function setResult(key: string, result: ButtonResult | null): void {
  const next = new Map(results)
  if (result) next.set(key, result)
  else next.delete(key)
  results = next
  emit()
}

/** Keeps how each button's background command ended; called once, before the first render. */
export function startNotificationButtons(): void {
  cardTerminals().onEnded((terminalId) => {
    const key = [...started].find(([, id]) => id === terminalId)?.[0]
    if (key === undefined) return
    // Read now: a temporary shell's state goes with it once every listener has seen it end.
    const status = triggerStatus(cardTerminals().runState(terminalId), [])
    if (status.kind === 'done') setResult(key, { kind: 'done', line: status.line })
    else if (status.kind === 'failed') {
      setResult(key, { kind: 'failed', line: triggerStatusLabel(status) })
    }
    const next = new Map(started)
    next.delete(key)
    started = next
    emit()
  })
}

/**
 * Runs a notification's button in the notification's workspace. A background command is typed
 * into a hidden temporary terminal that ends with it (its result kept); a `show` one into a new
 * terminal that stays, which `show` then puts in front; a `board` one is a Bikube action, run by
 * the app as the workspace's Orchestrator would run it, its output or error the result. A button
 * whose terminal still runs starts no second one: it answers with that terminal. Answers with the
 * terminal to show, if any.
 */
export function runNotificationButton(
  notificationId: string,
  index: number
): { terminalId: string; show: boolean } | null {
  const notification = list.find((n) => n.id === notificationId)
  const button = notification?.buttons[index]
  if (!notification || !button) return null
  const key = `${notificationId}:${index}`
  const running = started.get(key)
  if (running !== undefined && isRunning(running)) return { terminalId: running, show: true }
  const workspace = workspaceStore
    .getState()
    .workspaces.find((w) => w.id === notification.workspaceId)
  if (!workspace) return null
  if (button.mode === 'board') {
    const action = parseBoardAction(button.command)
    if (!action.ok) {
      setResult(key, { kind: 'failed', line: action.error })
      return null
    }
    setResult(key, null)
    void answerLocally(orchestratorId(workspace.id), action.command, undefined, true).then(
      (reply) =>
        setResult(
          key,
          reply.ok
            ? { kind: 'done', line: (reply.output ?? '').trim() }
            : { kind: 'failed', line: reply.error.replace(/^board: /, '') }
        ),
      () => setResult(key, { kind: 'failed', line: 'Bikube could not run it' })
    )
    return null
  }
  const shown = button.mode === 'show'
  const added = workspaceStore.createTemporaryShell(workspace.id, button.command, {
    background: !shown
  })
  if (!added.ok) {
    setResult(key, { kind: 'failed', line: added.error.message })
    return null
  }
  setResult(key, null)
  started = new Map(started).set(key, added.value.id)
  emit()
  if (shown) startCard(workspace.id, added.value.id)
  else startInBackground(workspace.id, added.value.id)
  return { terminalId: added.value.id, show: shown }
}
