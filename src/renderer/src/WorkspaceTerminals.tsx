import { useState } from 'react'
import {
  AppWindow,
  Blocks,
  Bot,
  FileCode2,
  GitBranch,
  MessagesSquare,
  Network,
  X
} from 'lucide-react'
import { AGENT_PRESETS, isAgentKind } from '../../core/agent-presets'
import { terminalStatusLabel, type OpenTerminal } from '../../core/open-terminals'
import { formatAge } from '../../core/status-time'
import { ToolIcon } from './AgentLogo'
import { closeCard } from './card-actions'
import { useCardStatus } from './card-terminals'
import { useInWindow } from './card-windows'
import { SMALL_ICON } from './icons'
import StatusIcon from './StatusIcon'
import { useDirtyCount } from './editor-files'
import { baseName, tabPath, type EditorTab } from '../../core/editor-tabs'
import FileIcon from './FileIcon'
import DirtyDot from './DirtyDot'
import { homeDir } from './home'
import { useRedrawClock } from './status-times'
import { showMainAgent, showSubagent, useSubagents, useViewedSubagent } from './subagents'

interface WorkspaceTerminalsProps {
  terminals: readonly OpenTerminal[]
  /** The card or shell open at full size in the active workspace, or null. */
  currentId: string | null
  onOpen: (workspaceId: string, cardId: string) => void
  /**
   * While the terminal modifier is held, each row's Ctrl+digit number (Alt+digit off macOS) by
   * card id, shown in place of its logo; else null.
   */
  numbers: ReadonlyMap<string, number> | null
  /** The workspace's Agent setup row while that page is its view (#68 D3), else null. */
  agentSetup?: { current: boolean; onOpen: () => void } | null
  /** The workspace's Message board row while it is open (#85 D17), else null. */
  messageBoard?: { current: boolean; onOpen: () => void } | null
  /** The workspace's Architecture row while its diagram is open, else null. */
  architecture?: { current: boolean; onOpen: () => void } | null
  /** The workspace's Git row while its Git view is open, else null. */
  git?: { current: boolean; onOpen: () => void } | null
  /** The workspace's file editor while it has open files (#83 D4): one row after the rest. */
  files?: FileEditorRowProps | null
  /** Settings' A row per file: each open file's row in tab order, in place of `files`' row. */
  fileTabs?: FileTabRows | null
}

interface FileEditorRowProps {
  workspaceId: string
  /** How many files are open; no row at 0. */
  count: number
  /** The editor is on screen, its row marked current. */
  current: boolean
  onOpen: () => void
  /** Closes every open file, asking for each dirty one first. */
  onClose: () => void
}

interface FileTabRows {
  workspaceId: string
  tabs: readonly EditorTab[]
  /** The workspace's folder, for each row's tooltip path. */
  folder: string
  /** The tab in front in the editor on screen, its row marked current; else null. */
  currentId: string | null
  onOpen: (tabId: string) => void
}

/**
 * A workspace's running cards and shells, nested under its sidebar row, each opened as a palette
 * pick opens it (switching workspace, or focusing its own window). Each shows what it runs: its
 * agent's logo, and its stretch of the tree's line, in the board tag's colour (`data-kind`). A
 * card waiting for the user or asking a question shows it here, on the card itself.
 */
function WorkspaceTerminals({
  terminals,
  currentId,
  onOpen,
  numbers,
  agentSetup = null,
  messageBoard = null,
  architecture = null,
  git = null,
  files = null,
  fileTabs = null
}: WorkspaceTerminalsProps): React.JSX.Element | null {
  const editor = !fileTabs && files && files.count > 0 ? files : null
  const tabRows = fileTabs?.tabs ?? []
  if (
    terminals.length === 0 &&
    !agentSetup &&
    !messageBoard &&
    !architecture &&
    !git &&
    !editor &&
    tabRows.length === 0
  ) {
    return null
  }
  return (
    <ul className="workspace-terminals" data-testid="workspace-terminals">
      {terminals.map((row) => (
        <TerminalRow
          key={row.cardId}
          row={row}
          current={row.cardId === currentId}
          onOpen={onOpen}
          number={numbers?.get(row.cardId) ?? null}
        />
      ))}
      {agentSetup && <AgentSetupRow {...agentSetup} />}
      {messageBoard && <MessageBoardRow {...messageBoard} />}
      {architecture && <ArchitectureRow {...architecture} />}
      {git && <GitRow {...git} />}
      {editor && <FileEditorRow {...editor} />}
      {fileTabs &&
        tabRows.map((tab) => (
          <FileRow
            key={tab.id}
            workspaceId={fileTabs.workspaceId}
            tab={tab}
            folder={fileTabs.folder}
            current={tab.id === fileTabs.currentId}
            onOpen={() => fileTabs.onOpen(tab.id)}
          />
        ))}
    </ul>
  )
}

/**
 * The workspace's Agent setup page, after its cards and shells while it is the workspace's view
 * (#68 D3): neutral, with no status; a click shows it.
 */
function AgentSetupRow({
  current,
  onOpen
}: {
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        className={current ? 'workspace-terminal active' : 'workspace-terminal'}
        data-testid="workspace-agent-setup"
        aria-current={current ? 'true' : undefined}
        title="Agent setup"
        onClick={onOpen}
      >
        <span className="workspace-terminal-kind">
          <Blocks {...SMALL_ICON} />
        </span>
        <span className="workspace-terminal-title">Agent setup</span>
      </button>
    </li>
  )
}

/**
 * The workspace's Message board, after its Agent setup row while it is open (#85 D17): neutral,
 * with no status; a click shows it.
 */
function MessageBoardRow({
  current,
  onOpen
}: {
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        className={current ? 'workspace-terminal active' : 'workspace-terminal'}
        data-testid="workspace-message-board"
        aria-current={current ? 'true' : undefined}
        title="Message board"
        onClick={onOpen}
      >
        <span className="workspace-terminal-kind">
          <MessagesSquare {...SMALL_ICON} />
        </span>
        <span className="workspace-terminal-title">Message board</span>
      </button>
    </li>
  )
}

/** The workspace's Git view while it is open: listed until its close button. */
function GitRow({ current, onOpen }: { current: boolean; onOpen: () => void }): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        className={current ? 'workspace-terminal active' : 'workspace-terminal'}
        data-testid="workspace-git"
        aria-current={current ? 'true' : undefined}
        title="Git"
        onClick={onOpen}
      >
        <span className="workspace-terminal-kind">
          <GitBranch {...SMALL_ICON} />
        </span>
        <span className="workspace-terminal-title">Git</span>
      </button>
    </li>
  )
}

/** The workspace's architecture diagram while it is open: listed until its close button. */
function ArchitectureRow({
  current,
  onOpen
}: {
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        className={current ? 'workspace-terminal active' : 'workspace-terminal'}
        data-testid="workspace-architecture"
        aria-current={current ? 'true' : undefined}
        title="Architecture"
        onClick={onOpen}
      >
        <span className="workspace-terminal-kind">
          <Network {...SMALL_ICON} />
        </span>
        <span className="workspace-terminal-title">Architecture</span>
      </button>
    </li>
  )
}

/**
 * The workspace's file editor (#83 D4): one row for all its open files, their count, a dot while
 * any is dirty; a click shows the editor with its tab in front, its × closes every file.
 */
function FileEditorRow({
  workspaceId,
  count,
  current,
  onOpen,
  onClose
}: FileEditorRowProps): React.JSX.Element {
  const dirty = useDirtyCount(workspaceId)
  const files = count === 1 ? '1 open file' : `${count} open files`
  return (
    <li className="workspace-file-item">
      <button
        type="button"
        className={
          current ? 'workspace-terminal workspace-file active' : 'workspace-terminal workspace-file'
        }
        data-testid="workspace-file"
        aria-current={current ? 'true' : undefined}
        title={`File editor · ${files}`}
        onClick={onOpen}
      >
        <span className="workspace-terminal-kind">
          <FileCode2 {...SMALL_ICON} />
        </span>
        <span className="workspace-terminal-title">File editor</span>
        {dirty > 0 && (
          <span
            className="file-dirty-dot"
            data-testid="workspace-file-dirty"
            role="img"
            aria-label="Unsaved changes"
            title="Unsaved changes"
          />
        )}
        <span className="workspace-file-count" data-testid="workspace-file-count">
          {count}
        </span>
      </button>
      <button
        type="button"
        className="icon-btn workspace-terminal-close"
        data-testid="workspace-file-close"
        aria-label="Close file editor"
        title="Close file editor"
        onClick={onClose}
      >
        <X {...SMALL_ICON} />
      </button>
    </li>
  )
}

/**
 * An open file, with Settings' A row per file: its icon and name, a dot while dirty, its path as
 * the tooltip; no number, no status. A click shows its tab in the editor.
 */
function FileRow({
  workspaceId,
  tab,
  folder,
  current,
  onOpen
}: {
  workspaceId: string
  tab: EditorTab
  folder: string
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  const name = baseName(tab.id)
  return (
    <li>
      <button
        type="button"
        className={
          current
            ? 'workspace-terminal workspace-file workspace-file-tab active'
            : 'workspace-terminal workspace-file workspace-file-tab'
        }
        data-testid="workspace-file-tab"
        aria-current={current ? 'true' : undefined}
        title={tabPath(tab.ref, folder, homeDir())}
        onClick={onOpen}
      >
        <span className="workspace-terminal-kind">
          <FileIcon name={name} kind="file" />
        </span>
        <span className="workspace-terminal-title">{name}</span>
        <DirtyDot workspaceId={workspaceId} id={tab.id} testId="workspace-file-tab-dirty" />
      </button>
    </li>
  )
}

/**
 * A running card's or shell's row; one reopened at launch and not started yet (#84 D3) is muted,
 * `Not started`, with a close button that forgets it unstarted. In the Split sidebar's Agents section (#79 D5) it also names
 * its workspace (`workspaceName`), under its title and in its tooltip, and how long it has been
 * in its group (`since`, D6) before its status mark. A shell, which has no board card, shows its
 * `board status .` text under its title (#81 D3), as does the Orchestrator (D9).
 */
export function TerminalRow({
  row,
  current,
  onOpen,
  number,
  workspaceName,
  since
}: {
  row: OpenTerminal
  current: boolean
  onOpen: WorkspaceTerminalsProps['onOpen']
  number: number | null
  workspaceName?: string
  since?: number
}): React.JSX.Element {
  const inWindow = useInWindow(row.cardId)
  const { agentStatus } = useCardStatus(row.cardId)
  // A shell and the Orchestrator have no board card to show it on (#81 D3, D9).
  const shellStatus = row.kind !== 'card' ? agentStatus : undefined
  const needsYou = row.activity === 'waiting' || row.activity === 'question'
  const classes = ['workspace-terminal']
  if (current) classes.push('active')
  if (needsYou) classes.push('needs-you')
  if (row.pending) classes.push('not-started')
  const name = `${row.title} (${toolName(row)})${row.pending ? ` · ${terminalStatusLabel(row)}` : ''}`
  return (
    // Its tool's `--kind` colour, as the board's tag reads it, inherited by the row.
    <li data-kind={row.tool} className={row.pending ? 'workspace-terminal-pending' : undefined}>
      <button
        type="button"
        className={classes.join(' ')}
        data-testid="workspace-terminal"
        data-kind={row.kind}
        data-pending={row.pending ? 'true' : undefined}
        aria-current={current ? 'true' : undefined}
        title={workspaceName === undefined ? name : `${name} · ${workspaceName}`}
        onClick={() => {
          onOpen(row.workspaceId, row.cardId)
          showMainAgent(row.cardId)
        }}
      >
        {number !== null ? (
          <span className="workspace-terminal-kind held-number" data-testid="terminal-number">
            {number}
          </span>
        ) : (
          <span className="workspace-terminal-kind" data-testid="workspace-terminal-kind">
            <ToolIcon tool={row.tool} />
          </span>
        )}
        {workspaceName === undefined && !shellStatus ? (
          <span className="workspace-terminal-title" data-testid="workspace-terminal-title">
            {row.title}
          </span>
        ) : (
          <span className="workspace-terminal-text">
            <span className="workspace-terminal-title" data-testid="workspace-terminal-title">
              {row.title}
            </span>
            {workspaceName !== undefined && (
              <span className="workspace-terminal-workspace" data-testid="agent-row-workspace">
                {workspaceName}
              </span>
            )}
            {shellStatus && (
              <span
                className="workspace-terminal-workspace"
                data-testid="workspace-terminal-status"
                title={shellStatus}
              >
                {shellStatus}
              </span>
            )}
          </span>
        )}
        {inWindow && (
          <span
            className="workspace-terminal-window"
            data-testid="workspace-terminal-in-window"
            title="In its own window"
            aria-label="In its own window"
          >
            <AppWindow {...SMALL_ICON} />
          </span>
        )}
        {workspaceName !== undefined && since !== undefined && !row.pending && (
          <AgentTime since={since} />
        )}
        <StatusMark activity={row.activity} pending={row.pending} />
      </button>
      {row.pending && (
        <button
          type="button"
          className="icon-btn workspace-terminal-close"
          data-testid="workspace-terminal-close"
          aria-label={`Close ${row.title}`}
          title={`Close ${row.title}`}
          onClick={() => closeCard(row.cardId)}
        >
          <X {...SMALL_ICON} />
        </button>
      )}
      <SubagentRows row={row} current={current} onOpen={onOpen} />
    </li>
  )
}

/** How many subagents show before the row that shows the rest. */
const SHOWN_SUBAGENTS = 10

/**
 * The subagents a session is running, nested under its row: smaller, on a dashed branch, with a
 * robot in place of a logo and no status or number, so none reads as a session of its own. A
 * click opens the session's terminal and switches Claude Code to that agent.
 */
function SubagentRows({
  row,
  current,
  onOpen
}: {
  row: OpenTerminal
  current: boolean
  onOpen: WorkspaceTerminalsProps['onOpen']
}): React.JSX.Element | null {
  const subagents = useSubagents(row.cardId)
  const viewed = useViewedSubagent(row.cardId, current && subagents.length > 0)
  const [all, setAll] = useState(false)
  if (subagents.length === 0) return null
  const more = subagents.length - SHOWN_SUBAGENTS
  return (
    <ul
      className="workspace-subagents"
      data-testid="workspace-subagents"
      aria-label={`Subagents of ${row.title}`}
    >
      {(all ? subagents : subagents.slice(0, SHOWN_SUBAGENTS)).map((subagent) => {
        const shown = subagent.id === viewed
        const title = subagent.description ?? subagent.name
        return (
          <li key={subagent.id}>
            <button
              type="button"
              className={shown ? 'workspace-subagent active' : 'workspace-subagent'}
              data-testid="workspace-subagent"
              aria-current={shown ? 'true' : undefined}
              title={`Subagent of ${row.title} · ${subagent.name}\n${title}`}
              onClick={() => {
                onOpen(row.workspaceId, row.cardId)
                showSubagent(row.cardId, subagent.id)
              }}
            >
              <Bot {...SMALL_ICON} size={12} />
              <span className="workspace-subagent-title">{title}</span>
            </button>
          </li>
        )
      })}
      {more > 0 && (
        <li>
          <button
            type="button"
            className="workspace-subagent"
            data-testid="workspace-subagents-more"
            onClick={() => setAll(!all)}
          >
            {all ? 'Show fewer' : `Show all (${more} more)`}
          </button>
        </li>
      )}
    </ul>
  )
}

/** How long an agent row has been in its group (#79 D5), redrawn every 30 s. */
function AgentTime({ since }: { since: number }): React.JSX.Element {
  const now = useRedrawClock()
  return (
    <span className="workspace-terminal-time" data-testid="agent-row-time">
      {formatAge(now - since)}
    </span>
  )
}

/** What a row runs, for its tooltip: a shell, a plain card's shell, an agent or a command. */
function toolName(row: OpenTerminal): string {
  if (row.kind === 'shell') return 'shell'
  if (row.tool === 'claude') return 'Claude Code'
  if (isAgentKind(row.tool)) return AGENT_PRESETS[row.tool].label
  return row.tool === 'custom' ? 'Custom command' : 'Shell'
}

/** The terminal's status icon (`StatusIcon`), named by tooltip; `Not started` while pending. */
export function StatusMark({
  activity,
  pending
}: {
  activity: OpenTerminal['activity']
  pending?: true
}): React.JSX.Element {
  const status = pending ? 'pending' : (activity ?? 'running')
  const label = terminalStatusLabel({ activity, pending })
  return (
    <span
      className="workspace-terminal-activity"
      data-testid="workspace-terminal-activity"
      data-activity={status}
      title={label}
      aria-label={label}
    >
      <StatusIcon status={status} />
    </span>
  )
}

export default WorkspaceTerminals
