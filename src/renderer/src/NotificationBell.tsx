import {
  Bell,
  BellOff,
  Check,
  LayoutDashboard,
  Play,
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  SquareTerminal,
  TriangleAlert,
  X
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatAgo } from '../../core/events'
import {
  badgeText,
  unreadCount,
  type AppNotification,
  type NotificationTone
} from '../../core/notifications'
import { openForBoard } from './board-starts'
import { useRunningIds } from './card-terminals'
import { ICON, SMALL_ICON } from './icons'
import {
  clearNotifications,
  markAllRead,
  removeNotification,
  runNotificationButton,
  setNotificationPanel,
  useNotificationPanel,
  useNotifications,
  useButtonResults,
  useStartedButtons
} from './notifications'
import { useNow } from './use-now'
import { useWorkspaceState, workspaceStore } from './store'
import Tooltip from './Tooltip'

/**
 * The sidebar bell: every notification agents sent with `board notify` and Bikube's own about
 * scheduled events, for all workspaces. Its badge counts the unread ones; a click opens the list
 * under it, newest first, which reads them all once it closes. Each notification shows its title,
 * workspace, sender and message, and its buttons: a click runs the button's command in a new
 * background terminal of that workspace.
 */
function NotificationBell(): React.JSX.Element {
  const list = useNotifications()
  const open = useNotificationPanel()
  const unread = unreadCount(list)
  const button = useRef<HTMLButtonElement>(null)
  const badge = badgeText(unread)
  return (
    <>
      <Tooltip
        label="Notifications"
        description="What agents and scheduled events want you to see or act on"
        align="start"
        className="bell-anchor"
      >
        <button
          ref={button}
          type="button"
          className="icon-btn notification-bell"
          data-testid="notification-bell"
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-unread={unread > 0}
          onClick={() => setNotificationPanel(!open)}
        >
          <Bell {...ICON} />
          {badge && (
            <span
              className="notification-badge"
              data-testid="notification-badge"
              aria-hidden="true"
            >
              {badge}
            </span>
          )}
        </button>
      </Tooltip>
      {open && <NotificationPanel anchor={button} list={list} />}
    </>
  )
}

/** What a button does, as its icon: a background command, a terminal shown, a Bikube action. */
const MODE_ICONS = { background: Play, show: SquareTerminal, board: LayoutDashboard } as const

const TONE_ICONS: Record<NotificationTone, typeof Info> = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert
}

function NotificationPanel({
  anchor,
  list
}: {
  anchor: React.RefObject<HTMLButtonElement | null>
  list: readonly AppNotification[]
}): React.JSX.Element {
  const panel = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(8)
  const [top, setTop] = useState(40)
  // The ones unread when it opened stay marked while it shows.
  const [fresh] = useState(() => new Set(list.filter((n) => !n.read).map((n) => n.id)))
  const now = useNow(30_000)

  useLayoutEffect(() => {
    const place = (): void => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      setTop(rect.bottom + 6)
      setLeft(Math.max(8, Math.min(rect.left, window.innerWidth - 408)))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])

  useEffect(() => {
    const opener = anchor.current
    panel.current?.focus()
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (panel.current?.contains(target) || opener?.contains(target)) return
      setNotificationPanel(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setNotificationPanel(false)
      opener?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      // Seen: everything listed is read once the list closes.
      markAllRead()
    }
  }, [anchor])

  return createPortal(
    <div
      ref={panel}
      className="notification-panel"
      data-testid="notification-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications"
      tabIndex={-1}
      style={{ top, left }}
    >
      <header className="notification-panel-header">
        <h2>Notifications</h2>
        {list.length > 0 && (
          <button
            type="button"
            className="btn btn-small"
            data-testid="notification-clear"
            onClick={clearNotifications}
          >
            Clear all
          </button>
        )}
      </header>
      {list.length === 0 ? (
        <div className="notification-empty" data-testid="notification-empty">
          <BellOff size={22} aria-hidden="true" />
          <p className="notification-empty-title">No notifications</p>
          <p>
            Agents send them with <code>board notify</code>, and scheduled events when a run fails
            or needs you.
          </p>
        </div>
      ) : (
        <ul className="notification-list" aria-label="Notifications">
          {list.map((notification) => (
            <NotificationItem
              key={notification.id}
              notification={notification}
              now={now}
              fresh={fresh.has(notification.id) || !notification.read}
            />
          ))}
        </ul>
      )}
    </div>,
    document.body
  )
}

function NotificationItem({
  notification,
  now,
  fresh
}: {
  notification: AppNotification
  now: number
  fresh: boolean
}): React.JSX.Element {
  const { workspaces } = useWorkspaceState()
  const workspace = workspaces.find((w) => w.id === notification.workspaceId)
  const started = useStartedButtons()
  const results = useButtonResults()
  const terminals = [
    ...notification.buttons.map((_, index) => started.get(`${notification.id}:${index}`)),
    notification.terminalId
  ].filter((id): id is string => id !== undefined)
  const running = useRunningIds(terminals.map((id) => ({ id })))
  const Icon = TONE_ICONS[notification.tone]
  const show = (terminalId: string): void => {
    setNotificationPanel(false)
    openForBoard(notification.workspaceId, terminalId)
  }
  const about = notification.terminalId
  return (
    <li
      className="notification-item"
      data-testid="notification"
      data-tone={notification.tone}
      data-unread={fresh}
    >
      <span
        className={`notification-tone notification-tone-${notification.tone}`}
        aria-hidden="true"
      >
        <Icon {...ICON} />
      </span>
      <div className="notification-main">
        <div className="notification-head">
          <h3 className="notification-title" data-testid="notification-title">
            {notification.title}
          </h3>
          <time className="notification-time" dateTime={new Date(notification.at).toISOString()}>
            {formatAgo(notification.at, now)}
          </time>
        </div>
        <p className="notification-origin">
          {workspace ? (
            <button
              type="button"
              className="notification-workspace"
              data-testid="notification-workspace"
              title={`Show ${workspace.name}`}
              onClick={() => {
                setNotificationPanel(false)
                workspaceStore.selectWorkspace(workspace.id)
              }}
            >
              {workspace.name}
            </button>
          ) : (
            <span className="notification-workspace-gone" data-testid="notification-workspace">
              {notification.workspace || 'Deleted workspace'}
            </span>
          )}
          {notification.source && (
            <span className="notification-source">{notification.source}</span>
          )}
        </p>
        {notification.body && (
          <p className="notification-body" data-testid="notification-body">
            {notification.body}
          </p>
        )}
        {(notification.buttons.length > 0 || (about && running.has(about))) && (
          <div className="notification-buttons">
            {about && running.has(about) && (
              <button
                type="button"
                className="btn btn-small btn-primary"
                data-testid="notification-open-terminal"
                onClick={() => show(about)}
              >
                <SquareTerminal {...SMALL_ICON} />
                Open terminal
              </button>
            )}
            {notification.buttons.map((button, index) => {
              const key = `${notification.id}:${index}`
              const terminal = started.get(key)
              const live = terminal !== undefined && running.has(terminal)
              const result = live ? undefined : results.get(key)
              const ModeIcon = MODE_ICONS[button.mode ?? 'background']
              const how =
                button.mode === 'board'
                  ? `Bikube runs: board ${button.command.replace(/^board\s+/, '')}`
                  : button.mode === 'show'
                    ? `Opens a new terminal in ${workspace?.name ?? ''} and runs:\n${button.command}`
                    : `Runs in the background in ${workspace?.name ?? ''}:\n${button.command}`
              return (
                <button
                  key={index}
                  type="button"
                  className="btn btn-small notification-button"
                  data-testid="notification-button"
                  data-mode={button.mode ?? 'background'}
                  data-running={live}
                  data-result={result?.kind}
                  disabled={!workspace}
                  title={
                    !workspace
                      ? 'Its workspace is gone'
                      : live
                        ? `Running: ${button.command}\nClick to show its terminal`
                        : how
                  }
                  onClick={() => {
                    if (live && terminal) return show(terminal)
                    const ran = runNotificationButton(notification.id, index)
                    if (ran?.show) show(ran.terminalId)
                  }}
                >
                  {live && button.mode !== 'show' ? (
                    <LoaderCircle {...SMALL_ICON} className="notification-button-spinner" />
                  ) : result?.kind === 'done' ? (
                    <Check {...SMALL_ICON} className="notification-button-done" />
                  ) : result?.kind === 'failed' ? (
                    <X {...SMALL_ICON} className="notification-button-failed" />
                  ) : (
                    <ModeIcon {...SMALL_ICON} className="notification-button-mode" />
                  )}
                  {button.label}
                </button>
              )
            })}
          </div>
        )}
        {notification.buttons.map((button, index) => {
          const key = `${notification.id}:${index}`
          const result = results.get(key)
          const terminal = started.get(key)
          if (!result?.line || (terminal !== undefined && running.has(terminal))) return null
          return (
            <p
              key={index}
              className={`notification-result notification-result-${result.kind}`}
              data-testid="notification-result"
              role={result.kind === 'failed' ? 'alert' : 'status'}
            >
              <span className="notification-result-label">{button.label}:</span> {result.line}
            </p>
          )
        })}
      </div>
      <button
        type="button"
        className="icon-btn notification-dismiss"
        data-testid="notification-dismiss"
        aria-label={`Dismiss ${notification.title}`}
        title="Dismiss"
        onClick={() => removeNotification(notification.id)}
      >
        <X {...SMALL_ICON} />
      </button>
    </li>
  )
}

export default NotificationBell
