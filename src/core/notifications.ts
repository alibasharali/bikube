/**
 * The app's notifications: what agents post with `board notify` and what Bikube itself reports
 * (an event run that failed or needs an answer), listed under the title bar's bell. Each has a
 * title, the workspace it came from, a body and up to 5 buttons; a button runs its command in a
 * new background terminal of that workspace when the user clicks it. This machine's: kept in
 * `<userData>/bikube-notifications.json`. Plain TS.
 */

import { parseBoardAction } from './board-action'

export const NOTIFICATIONS_FILE = 'bikube-notifications.json'

export const MAX_NOTIFICATIONS = 200
export const MAX_NOTIFICATION_TITLE = 120
export const MAX_NOTIFICATION_BODY = 2000
export const MAX_NOTIFICATION_BUTTONS = 5
export const MAX_BUTTON_LABEL = 40
export const MAX_BUTTON_COMMAND = 2000

/**
 * How a button runs: in a background terminal that ends with its command (the default, absent),
 * in a new terminal shown to the user (`show`), or as a Bikube action, a `board` command the app
 * runs itself with no terminal (`board`).
 */
export type ButtonMode = 'show' | 'board'

export const isButtonMode = (value: unknown): value is ButtonMode =>
  value === 'show' || value === 'board'

export interface NotificationButton {
  label: string
  /**
   * One line: a shell command typed into a new terminal of the notification's workspace, or for
   * a `board` button a `board` command line (`create Todo 'Fix it'`).
   */
  command: string
  /** Absent for a background command. */
  mode?: ButtonMode
}

/** What it is about, for its icon: an agent's own post is `info`. */
export type NotificationTone = 'info' | 'success' | 'warning' | 'error'

const TONES: readonly NotificationTone[] = ['info', 'success', 'warning', 'error']

export const isNotificationTone = (value: unknown): value is NotificationTone =>
  typeof value === 'string' && (TONES as readonly string[]).includes(value)

export interface AppNotification {
  id: string
  title: string
  /** '' for none. */
  body: string
  workspaceId: string
  /** The workspace's name when it was posted, shown even after the workspace is gone. */
  workspace: string
  /** Who posted it: a card's or terminal's title, or an event's name; absent for none. */
  source?: string
  tone: NotificationTone
  at: number
  read: boolean
  buttons: NotificationButton[]
  /** A terminal the notification is about, offered as Open terminal while it runs. */
  terminalId?: string
}

export interface NotificationsFile {
  version: 1
  /** Newest first. */
  notifications: AppNotification[]
}

export const EMPTY_NOTIFICATIONS: NotificationsFile = { version: 1, notifications: [] }

export interface NotificationDraft {
  title: string
  body?: string
  tone?: NotificationTone
  buttons?: readonly NotificationButton[]
}

export type DraftCheck =
  | {
      ok: true
      value: Required<Pick<NotificationDraft, 'title' | 'body' | 'tone'>> & {
        buttons: NotificationButton[]
      }
    }
  | { ok: false; error: string }

/** Control characters out (new lines too unless `lines`), trimmed. */
function clean(text: string, lines = false): string {
  const kept = lines
    ? // eslint-disable-next-line no-control-regex
      text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    : // eslint-disable-next-line no-control-regex
      text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ')
  return kept.trim()
}

const length = (text: string): number => Array.from(text).length

/**
 * A notification as `board notify` may post it: a title of 1 to 120 characters on one line, a
 * body of at most 2,000, at most 5 buttons each with a label of 1 to 40 characters and a one-line
 * command of 1 to 2,000. The error is the CLI's line.
 */
export function checkNotification(draft: NotificationDraft): DraftCheck {
  const title = clean(draft.title)
  if (!title) return { ok: false, error: 'board: a notification needs a title' }
  if (length(title) > MAX_NOTIFICATION_TITLE) {
    return { ok: false, error: `board: the title is over ${MAX_NOTIFICATION_TITLE} characters` }
  }
  const body = clean(draft.body ?? '', true)
  if (length(body) > MAX_NOTIFICATION_BODY) {
    return { ok: false, error: `board: the message is over ${MAX_NOTIFICATION_BODY} characters` }
  }
  const raw = draft.buttons ?? []
  if (raw.length > MAX_NOTIFICATION_BUTTONS) {
    return { ok: false, error: `board: at most ${MAX_NOTIFICATION_BUTTONS} buttons` }
  }
  const buttons: NotificationButton[] = []
  for (const button of raw) {
    const label = clean(button.label)
    if (!label) return { ok: false, error: 'board: a button needs a label' }
    if (length(label) > MAX_BUTTON_LABEL) {
      return { ok: false, error: `board: a button label is over ${MAX_BUTTON_LABEL} characters` }
    }
    const command = button.command.trim()
    if (!command) return { ok: false, error: `board: the button "${label}" needs a command` }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(command)) {
      return { ok: false, error: `board: the command of "${label}" must be one line` }
    }
    if (length(command) > MAX_BUTTON_COMMAND) {
      return {
        ok: false,
        error: `board: the command of "${label}" is over ${MAX_BUTTON_COMMAND} characters`
      }
    }
    const mode = isButtonMode(button.mode) ? button.mode : undefined
    if (mode === 'board') {
      const action = parseBoardAction(command)
      if (!action.ok) return action
    } else if (mode === undefined && (/[;&|]$/.test(command) || /(^|\s)#/.test(command))) {
      // Typed as `<command>; exit`, so its terminal ends with it.
      return {
        ok: false,
        error: `board: the command of "${label}" can't end with ; & or | or hold a # comment`
      }
    }
    buttons.push({ label, command, ...(mode && { mode }) })
  }
  return { ok: true, value: { title, body, tone: draft.tone ?? 'info', buttons } }
}

/** `list` with `notification` first, cut to the newest `MAX_NOTIFICATIONS`. */
export function addNotification(
  list: readonly AppNotification[],
  notification: AppNotification
): AppNotification[] {
  return [notification, ...list].slice(0, MAX_NOTIFICATIONS)
}

export const unreadCount = (list: readonly AppNotification[]): number =>
  list.reduce((count, n) => count + (n.read ? 0 : 1), 0)

/** The bell's badge: the count, `99+` past 99, '' for none. */
export const badgeText = (count: number): string =>
  count <= 0 ? '' : count > 99 ? '99+' : String(count)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isShortString = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max

function readNotification(raw: unknown): AppNotification | null {
  if (!isRecord(raw) || !isShortString(raw.id) || !isShortString(raw.workspaceId)) return null
  if (typeof raw.title !== 'string' || typeof raw.workspace !== 'string') return null
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null
  const buttons = Array.isArray(raw.buttons)
    ? raw.buttons.filter(
        (b): b is NotificationButton =>
          isRecord(b) &&
          typeof b.label === 'string' &&
          typeof b.command === 'string' &&
          (b.mode === undefined || isButtonMode(b.mode))
      )
    : []
  const checked = checkNotification({
    title: raw.title,
    body: typeof raw.body === 'string' ? raw.body : '',
    tone: isNotificationTone(raw.tone) ? raw.tone : 'info',
    buttons
  })
  if (!checked.ok) return null
  const source = typeof raw.source === 'string' ? clean(raw.source).slice(0, 200) : ''
  return {
    id: raw.id,
    ...checked.value,
    workspaceId: raw.workspaceId,
    workspace: clean(raw.workspace).slice(0, 200),
    ...(source && { source }),
    at: raw.at,
    read: raw.read === true,
    ...(isShortString(raw.terminalId) && { terminalId: raw.terminalId })
  }
}

/** The file's notifications, each checked and anything malformed dropped. */
export function validateNotificationsFile(raw: unknown): NotificationsFile {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.notifications)) {
    return EMPTY_NOTIFICATIONS
  }
  const ids = new Set<string>()
  const notifications: AppNotification[] = []
  for (const item of raw.notifications) {
    if (notifications.length >= MAX_NOTIFICATIONS) break
    const notification = readNotification(item)
    if (!notification || ids.has(notification.id)) continue
    ids.add(notification.id)
    notifications.push(notification)
  }
  return { version: 1, notifications }
}
