import { Bot, RefreshCw, SquareTerminal } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AGENT_PRESETS } from '../../core/agent-presets'
import {
  formatTokens,
  formatUntilReset,
  windowElapsed,
  type AgentsOverview,
  type LimitWindow
} from '../../core/agents-overview-types'
import { AGENT_COMMANDS, type AgentChoice } from '../../core/installed-agents'
import { formatAgo } from '../../core/workflows'
import AgentLogo from './AgentLogo'
import { openForBoard } from './board-starts'
import { useRunningIds } from './card-terminals'
import { ICON, SMALL_ICON } from './icons'
import { useInstalledAgents } from './installed-agents'
import { useWorkspaceState, workspaceStore } from './store'
import Tooltip from './Tooltip'
import { useNow } from './use-now'

const AGENTS: readonly AgentChoice[] = ['claude', 'codex', 'gemini', 'opencode', 'pi']

const agentName = (agent: AgentChoice): string =>
  agent === 'claude' ? 'Claude Code' : AGENT_PRESETS[agent].label

/** The tab's short name. */
const TAB_NAMES: Record<AgentChoice, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  pi: 'Pi'
}

/** How often the panel reads again while it shows. */
const REFRESH_MS = 60_000

/**
 * The title bar's Agents button, left of the bell: a panel with one tab per coding agent, each
 * showing its account and plan, its usage limits (how much of each window is used, how far
 * through the window the time is, and when it resets), how much it was used, and a button
 * starting it in a new terminal; a dot on its tab while one of its cards runs.
 */
function AgentsButton(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  // The tab last shown comes back when the panel opens again.
  const [picked, setPicked] = useState<AgentChoice | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <Tooltip
        label="Agents"
        description="Your coding agents: plan, usage limits and how much they ran"
        align="start"
        className="bell-anchor"
      >
        <button
          ref={button}
          type="button"
          className="icon-btn agents-button"
          data-testid="agents-button"
          aria-label="Agents"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Bot {...ICON} />
        </button>
      </Tooltip>
      {open && <AgentsPanel anchor={button} picked={picked} onPick={setPicked} onClose={close} />}
    </>
  )
}

function AgentsPanel({
  anchor,
  picked,
  onPick,
  onClose
}: {
  anchor: React.RefObject<HTMLButtonElement | null>
  /** The tab picked before; null for the first installed agent's. */
  picked: AgentChoice | null
  onPick: (agent: AgentChoice) => void
  onClose: () => void
}): React.JSX.Element {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(8)
  const [top, setTop] = useState(40)
  const [overview, setOverview] = useState<AgentsOverview | null>(null)
  const [reading, setReading] = useState(true)
  const now = useNow(30_000)
  const installed = useInstalledAgents()
  const state = useWorkspaceState()
  const cards = state.workspaces.flatMap((w) => w.cards)
  const runningIds = useRunningIds(cards)
  /** Whether one of the agent's cards runs: its tab's dot. */
  const running = (agent: AgentChoice): boolean =>
    cards.some((c) => c.startup.kind === agent && runningIds.has(c.id))
  const missing = (agent: AgentChoice): boolean => installed !== null && !installed.has(agent)
  const tab = picked ?? AGENTS.find((a) => !missing(a)) ?? 'claude'
  const pick = onPick

  // The first read shows as reading from the start; a refresh says so itself.
  const read = useCallback((fresh: boolean) => {
    void window.bikube.agents
      .overview(fresh)
      .then(setOverview)
      .catch(() => {})
      .finally(() => setReading(false))
  }, [])
  useEffect(() => {
    read(false)
    const timer = setInterval(() => read(false), REFRESH_MS)
    return () => clearInterval(timer)
  }, [read])

  useLayoutEffect(() => {
    const place = (): void => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      setTop(rect.bottom + 6)
      setLeft(Math.max(8, Math.min(rect.left, window.innerWidth - 448)))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])

  // Focused once, when it opens: a later render must not take the focus from a tab.
  useEffect(() => {
    panel.current?.focus()
  }, [])
  useEffect(() => {
    const opener = anchor.current
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (panel.current?.contains(target) || opener?.contains(target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      opener?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [anchor, onClose])

  /** Starts the agent in a new terminal of the active workspace and shows it. */
  const start = (agent: AgentChoice): void => {
    const workspace = state.workspaces.find((w) => w.id === state.activeId)
    if (!workspace) return
    const added = workspaceStore.createTemporaryShell(workspace.id, AGENT_COMMANDS[agent])
    if (!added.ok) return
    onClose()
    openForBoard(workspace.id, added.value.id)
  }
  const canStart = state.workspaces.some((w) => w.id === state.activeId)
  /** Left and Right move through the tabs, Home and End to the ends, as a tablist does. */
  const onTabKey = (event: React.KeyboardEvent): void => {
    const at = AGENTS.indexOf(tab)
    const to =
      event.key === 'ArrowRight'
        ? (at + 1) % AGENTS.length
        : event.key === 'ArrowLeft'
          ? (at - 1 + AGENTS.length) % AGENTS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? AGENTS.length - 1
              : -1
    if (to < 0) return
    event.preventDefault()
    pick(AGENTS[to])
    panel.current?.querySelector<HTMLElement>(`[data-agent-tab="${AGENTS[to]}"]`)?.focus()
  }

  return createPortal(
    <div
      ref={panel}
      className="notification-panel agents-panel"
      data-testid="agents-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Agents"
      tabIndex={-1}
      style={{ top, left }}
    >
      <header className="notification-panel-header agents-panel-header">
        <span className="agents-panel-mark" aria-hidden="true">
          <Bot size={18} />
        </span>
        <div className="agents-panel-heading">
          <h2>Agents</h2>
          <p data-testid="agents-today">
            {overview ? `${formatTokens(overview.claude.tokensToday)} tokens today` : 'Reading…'}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          data-testid="agents-refresh"
          aria-label="Refresh"
          title="Refresh"
          disabled={reading}
          onClick={() => {
            setReading(true)
            read(true)
          }}
        >
          <RefreshCw {...SMALL_ICON} className={reading ? 'agents-spin' : undefined} />
        </button>
      </header>
      <div className="agents-tabs" role="tablist" aria-label="Agents" onKeyDown={onTabKey}>
        {AGENTS.map((agent) => (
          <button
            key={agent}
            type="button"
            role="tab"
            id={`${id}-tab-${agent}`}
            className={missing(agent) ? 'agents-tab agents-tab-missing' : 'agents-tab'}
            data-testid="agents-tab"
            data-agent-tab={agent}
            data-kind={agent}
            aria-selected={agent === tab}
            aria-controls={`${id}-panel`}
            tabIndex={agent === tab ? 0 : -1}
            title={missing(agent) ? `${agentName(agent)} · Not installed` : agentName(agent)}
            onClick={() => pick(agent)}
          >
            <span className="agents-tab-logo">
              <AgentLogo tool={agent} size={15} />
              {running(agent) && <span className="agents-tab-dot" aria-hidden="true" />}
            </span>
            <span className="agents-tab-name">{TAB_NAMES[agent]}</span>
          </button>
        ))}
      </div>
      <div
        className="agents-body"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-tab-${tab}`}
        data-testid="agent-section"
        data-agent={tab}
        data-kind={tab}
      >
        <div className="agent-head">
          <span className="agent-head-logo">
            <AgentLogo tool={tab} size={20} />
          </span>
          <div className="agent-head-text">
            <h3>{agentName(tab)}</h3>
            <p data-testid="agent-account">
              {missing(tab) ? 'Not installed' : accountLine(tab, overview)}
            </p>
          </div>
          {!missing(tab) && (
            <button
              type="button"
              className="btn btn-small agent-start"
              data-testid="agent-start"
              title={
                canStart
                  ? `Starts ${agentName(tab)} in a new terminal of this workspace`
                  : 'Open a workspace to start one'
              }
              disabled={!canStart}
              onClick={() => start(tab)}
            >
              <SquareTerminal {...SMALL_ICON} />
              <span>New terminal</span>
            </button>
          )}
        </div>
        {missing(tab) ? (
          <p className="agent-none" data-testid="agent-missing">
            Your login shell doesn’t find <code>{AGENT_COMMANDS[tab]}</code>. Once it is installed
            and on your PATH it shows here, with a button to start it.
          </p>
        ) : (
          <>
            {tab === 'claude' && overview && <ClaudeTab overview={overview} now={now} />}
            {tab === 'codex' && overview && (
              <Limits
                limits={overview.codex.limits}
                at={overview.codex.limitsAt}
                now={now}
                none="Codex records its limits in its session files: they show here after it has run a session."
              />
            )}
            {tab !== 'claude' && tab !== 'codex' && (
              <Section title="Usage limits">
                <p className="agent-none">
                  {agentName(tab)} keeps no record of its limits on this machine that Bikube can
                  read.
                </p>
              </Section>
            )}
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

/** Who is signed in and on which plan, under the agent's name. */
function accountLine(agent: AgentChoice, overview: AgentsOverview | null): string {
  if (!overview) return 'Reading…'
  if (agent === 'claude') {
    const { account } = overview.claude
    if (!account) return 'Not signed in'
    return [account.name, account.organization, account.plan].filter(Boolean).join(' · ')
  }
  if (agent === 'codex') return overview.codex.plan ? `Plan: ${overview.codex.plan}` : 'Installed'
  return 'Installed'
}

function Section({
  title,
  aside,
  children
}: {
  title: string
  aside?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="agent-block">
      <div className="agent-block-head">
        <h4>{title}</h4>
        {aside && <span>{aside}</span>}
      </div>
      {children}
    </section>
  )
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function ClaudeTab({
  overview,
  now
}: {
  overview: AgentsOverview
  now: number
}): React.JSX.Element {
  const { account, limits, limitsAt, tokensToday, tokensWeek, sessionsToday, days, models } =
    overview.claude
  const most = Math.max(1, ...days.map((d) => d.tokens))
  return (
    <>
      <Limits
        limits={limits}
        at={limitsAt}
        now={now}
        none={
          account
            ? 'Claude Code reports its limits to sessions started in Bikube, for Pro, Max and Ultra plans. They show here after such a session’s first reply.'
            : 'Sign in to Claude Code to see its limits.'
        }
      />
      <Section title="Usage" aside="every project on this machine">
        <dl className="agent-tiles" data-testid="agent-stats">
          <div>
            <dt>Today</dt>
            <dd>{formatTokens(tokensToday)}</dd>
            <span>tokens</span>
          </div>
          <div>
            <dt>Sessions</dt>
            <dd>{sessionsToday}</dd>
            <span>today</span>
          </div>
          <div>
            <dt>7 days</dt>
            <dd>{formatTokens(tokensWeek)}</dd>
            <span>tokens</span>
          </div>
        </dl>
        {days.length > 0 && (
          <ol className="agent-days" data-testid="agent-days" aria-label="Tokens per day">
            {days.map((day, index) => (
              <li
                key={day.date}
                title={`${day.date}: ${formatTokens(day.tokens)} tokens`}
                className={index === days.length - 1 ? 'agent-day agent-day-today' : 'agent-day'}
              >
                <span className="agent-day-bar">
                  <span
                    style={{
                      height: `${Math.max(day.tokens > 0 ? 4 : 0, (day.tokens / most) * 100)}%`
                    }}
                  />
                </span>
                <span className="agent-day-name">
                  {WEEKDAYS[new Date(`${day.date}T12:00:00`).getDay()]}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>
      {models.length > 0 && (
        <Section title="Models" aside="7 days">
          <ul className="agent-models" data-testid="agent-models">
            {models.map((model) => (
              <li key={model.model}>
                <span className="agent-model-name" title={model.model}>
                  {model.model}
                </span>
                <span className="agent-model-bar">
                  <span style={{ width: `${(model.tokens / Math.max(1, tokensWeek)) * 100}%` }} />
                </span>
                <span className="agent-model-tokens">{formatTokens(model.tokens)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

/** An agent's limit windows, or why none shows. */
function Limits({
  limits,
  at,
  now,
  none
}: {
  limits: readonly LimitWindow[]
  /** When they were reported, ms. */
  at: number | null
  now: number
  none: string
}): React.JSX.Element {
  return (
    <Section
      title="Usage limits"
      aside={limits.length > 0 && at !== null ? `updated ${formatAgo(at, now)}` : undefined}
    >
      {limits.length === 0 ? (
        <p className="agent-none" data-testid="agent-no-limits">
          {none}
        </p>
      ) : (
        <ul className="agent-limits">
          {limits.map((limit) => (
            <LimitRow key={limit.label} limit={limit} now={now} />
          ))}
        </ul>
      )}
    </Section>
  )
}

const clock = (at: number, now: number): string =>
  new Date(at).toLocaleString(undefined, {
    ...(at - now > 20 * 60 * 60 * 1000 && { weekday: 'short' }),
    hour: '2-digit',
    minute: '2-digit'
  })

/**
 * One window: how much is used, its bar with a tick for how far through the window the time is,
 * when it resets and whether the use runs ahead of the time.
 */
function LimitRow({ limit, now }: { limit: LimitWindow; now: number }): React.JSX.Element {
  const elapsed = windowElapsed(limit, now)
  const used = Math.round(limit.used)
  const level = used >= 90 ? 'high' : used >= 70 ? 'mid' : 'low'
  // Ahead of the time by more than a tenth of the window: on course to run out before it resets.
  const pace =
    elapsed === null
      ? null
      : limit.used / 100 - elapsed > 0.1
        ? 'Running ahead of the window'
        : limit.used / 100 - elapsed < -0.1
          ? 'Well within the window'
          : 'On pace with the window'
  return (
    <li className="agent-limit" data-testid="agent-limit" data-level={level}>
      <div className="agent-limit-top">
        <span className="agent-limit-label">{limit.label}</span>
        <span className="agent-limit-used">{used}% used</span>
      </div>
      <span
        className="agent-limit-bar"
        role="meter"
        aria-label={`${limit.label} limit used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used}
      >
        <span className="agent-limit-fill" style={{ width: `${limit.used}%` }} />
        {elapsed !== null && (
          <span
            className="agent-limit-tick"
            style={{ left: `${elapsed * 100}%` }}
            title={`${Math.round(elapsed * 100)}% of the window has passed`}
          />
        )}
      </span>
      <div className="agent-limit-bottom">
        <span className="agent-limit-reset">
          {limit.resetsAt === null
            ? ''
            : `Resets in ${formatUntilReset(limit.resetsAt, now)} · ${clock(limit.resetsAt, now)}`}
        </span>
        {pace && <span className="agent-limit-pace">{pace}</span>}
      </div>
    </li>
  )
}

export default AgentsButton
