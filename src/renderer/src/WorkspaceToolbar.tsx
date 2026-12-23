import {
  GitBranch,
  Blocks,
  ChevronDown,
  CircleHelp,
  LoaderCircle,
  MessageSquarePlus,
  MessagesSquare,
  Network,
  Pencil,
  SquareTerminal,
  Trash2
} from 'lucide-react'
import { isStale } from '../../core/architecture'
import { unseenCount } from '../../core/message-board'
import { badgeLabel } from '../../core/message-board-view'
import { hasOrchestrator } from '../../core/orchestrator'
import type { Workspace } from '../../core/workspace-store'
import { ToolIcon } from './AgentLogo'
import { useArchitecture, useArchitectureStatus } from './architecture-data'
import { useCardStatus } from './card-terminals'
import { ICON, SMALL_ICON } from './icons'
import { useMessageBoard } from './message-boards'
import MenuButton from './MenuButton'
import { useOrchestratorStartup } from './orchestrator'
import { useRedrawClock } from './status-times'
import Tooltip from './Tooltip'
import { useActiveRuns, useWorkflows } from './workflows'

/**
 * The workspace's own buttons above its board (Kanban or Grid), left of the side panel: its
 * Orchestrator with its menu (#81 D5), its Agent setup page (#68 D2), its Message board (#85 D16),
 * Edit and Delete (which the sidebar doesn't show), and New terminal at the end.
 */
function WorkspaceToolbar({
  workspace,
  onAgentSetup,
  onMessageBoard,
  onArchitecture,
  onGit,
  onEdit,
  onDelete,
  onNewShell,
  onOrchestrator,
  onNewConversation
}: {
  workspace: Workspace
  onAgentSetup: () => void
  /** Opens the workspace's Message board (#85 D16). */
  onMessageBoard: () => void
  /** Opens the workspace's architecture diagram, or the question whether to map it. */
  onArchitecture: () => void
  /** Opens the workspace's Git view. */
  onGit: () => void
  onEdit: () => void
  onDelete: () => void
  /** The New shell action (#66 D1), as its shortcut runs it. */
  onNewShell: () => void
  /** Open orchestrator (#81 D6), as its shortcut runs it. */
  onOrchestrator: () => void
  /** New conversation… (#81 D11): its question. */
  onNewConversation: () => void
}): React.JSX.Element {
  return (
    <div
      className="workspace-toolbar"
      role="toolbar"
      aria-label={`${workspace.name} actions`}
      data-testid="workspace-toolbar"
    >
      <OrchestratorButton
        workspace={workspace}
        onOpen={onOrchestrator}
        onNewConversation={onNewConversation}
      />
      <Tooltip
        label="Agent setup"
        description="The skills, agents, hooks, MCP servers and settings Claude Code gets here"
        align="start"
      >
        <button
          type="button"
          className="btn btn-small workspace-toolbar-btn"
          data-testid="toolbar-agent-setup"
          onClick={onAgentSetup}
        >
          <Blocks {...SMALL_ICON} />
          <span className="workspace-toolbar-label">Agent setup</span>
        </button>
      </Tooltip>
      <MessageBoardButton
        workspaceId={workspace.id}
        on={workspace.messageBoard === true}
        onOpen={onMessageBoard}
      />
      <ArchitectureButton workspace={workspace} onOpen={onArchitecture} />
      {workspace.host === undefined && (
        <Tooltip
          label="Git"
          description="The repository’s commit graph: branches, worktrees, stashes and uncommitted work"
        >
          <button
            type="button"
            className="btn btn-small workspace-toolbar-btn"
            data-testid="toolbar-git"
            aria-label="Git"
            onClick={onGit}
          >
            <GitBranch {...SMALL_ICON} />
            <span className="workspace-toolbar-wide-label">Git</span>
          </button>
        </Tooltip>
      )}
      <Tooltip label="Edit workspace" description="Its name, folder, cards' agent and rules">
        <button
          type="button"
          className="btn btn-small workspace-toolbar-btn"
          data-testid="workspace-edit"
          aria-label={`Edit ${workspace.name}`}
          onClick={onEdit}
        >
          <Pencil {...SMALL_ICON} />
          <span className="workspace-toolbar-wide-label">Edit</span>
        </button>
      </Tooltip>
      <Tooltip
        label="Delete workspace"
        description="Removes its board after you confirm; its folder stays as it is"
      >
        <button
          type="button"
          className="btn btn-small workspace-toolbar-btn workspace-toolbar-danger"
          data-testid="workspace-delete"
          aria-label={`Delete ${workspace.name}`}
          onClick={onDelete}
        >
          <Trash2 {...SMALL_ICON} />
          <span className="workspace-toolbar-wide-label">Delete</span>
        </button>
      </Tooltip>
      <span className="workspace-toolbar-gap" />
      <Tooltip
        label="New terminal"
        description="Opens a new terminal in the workspace"
        shortcut="openShell"
        align="end"
      >
        <button
          type="button"
          className="icon-btn"
          data-testid="toolbar-new-shell"
          aria-label="New terminal"
          onClick={onNewShell}
        >
          <SquareTerminal {...ICON} />
        </button>
      </Tooltip>
    </div>
  )
}

/**
 * Architecture: the workspace's diagram, or the question whether to map it. A dot marks a diagram
 * the code moved on from, a spinner a run going.
 */
function ArchitectureButton({
  workspace,
  onOpen
}: {
  workspace: Workspace
  onOpen: () => void
}): React.JSX.Element {
  const snapshot = useArchitecture(workspace.id)
  const status = useArchitectureStatus(workspace.id)
  const workflow = useWorkflows(workspace.id).find((w) => w.system === 'architecture')
  const run = useActiveRuns().get(workflow?.id ?? '')
  const running = run !== undefined
  // Its agent stopped to ask something: the button says so instead of spinning.
  const asking = useCardStatus(run?.shellId ?? '').activity === 'question'
  const now = useRedrawClock()
  const stale = snapshot && status ? isStale(status, now) : false
  return (
    <Tooltip
      label="Architecture"
      description={
        snapshot
          ? stale
            ? 'The project’s architecture diagram; the code changed since it was drawn'
            : 'The project’s architecture diagram: its parts, how they talk and where they run'
          : 'Map this project’s architecture: its parts, how they talk and where they run'
      }
    >
      <button
        type="button"
        className="btn btn-small workspace-toolbar-btn"
        data-testid="toolbar-architecture"
        onClick={onOpen}
      >
        {asking ? (
          <CircleHelp {...SMALL_ICON} className="toolbar-asking" />
        ) : running ? (
          <LoaderCircle {...SMALL_ICON} className="toolbar-spin" />
        ) : (
          <Network {...SMALL_ICON} />
        )}
        <span className="workspace-toolbar-wide-label">Architecture</span>
        {asking && (
          <span className="toolbar-dot" data-testid="toolbar-architecture-asking">
            <span className="visually-hidden">Needs your answer</span>
          </span>
        )}
        {stale && !running && (
          <span className="toolbar-dot" data-testid="toolbar-architecture-stale">
            <span className="visually-hidden">Out of date</span>
          </span>
        )}
      </button>
    </Tooltip>
  )
}

/**
 * Message board (#85 D16), with a badge counting agents' messages updated since the user last saw
 * the board on this machine: none at 0, `99+` above 99, and none while the board is off (D21).
 */
function MessageBoardButton({
  workspaceId,
  on,
  onOpen
}: {
  workspaceId: string
  on: boolean
  onOpen: () => void
}): React.JSX.Element {
  const board = useMessageBoard(workspaceId)
  const unseen = on ? unseenCount(board) : 0
  const badge = badgeLabel(unseen)
  return (
    <Tooltip label="Message board" description="What this workspace's agents plan, do and changed">
      <button
        type="button"
        className="btn btn-small workspace-toolbar-btn workspace-toolbar-messages"
        data-testid="toolbar-message-board"
        aria-label={badge ? `Message board, ${unseen} new` : 'Message board'}
        onClick={onOpen}
      >
        <MessagesSquare {...SMALL_ICON} />
        {/* Shown only where the toolbar has room for it beside the others' labels. */}
        <span className="workspace-toolbar-messages-label">Message board</span>
        {badge && (
          <span className="workspace-toolbar-badge" data-testid="message-board-badge" aria-hidden>
            {badge}
          </span>
        )}
      </button>
    </Tooltip>
  )
}

/**
 * The Orchestrator button (#81 D5): opens the workspace's Orchestrator, with its agent's logo, and
 * a chevron menu holding New conversation…. An SSH workspace has none: the button shows disabled,
 * its tooltip saying why (D10), and no menu.
 */
function OrchestratorButton({
  workspace,
  onOpen,
  onNewConversation
}: {
  workspace: Workspace
  onOpen: () => void
  onNewConversation: () => void
}): React.JSX.Element {
  const local = hasOrchestrator(workspace)
  const startup = useOrchestratorStartup()
  return (
    <span
      className={
        local ? 'split-btn toolbar-split-btn' : 'split-btn split-btn-single toolbar-split-btn'
      }
    >
      <Tooltip
        label="Orchestrator"
        description={
          local
            ? "Opens the workspace's orchestrator agent"
            : 'The orchestrator needs a local workspace'
        }
        shortcut="openOrchestrator"
        align="start"
      >
        <button
          type="button"
          className="split-btn-main workspace-toolbar-btn"
          data-testid="toolbar-orchestrator"
          // Not `disabled`: its tooltip still shows on hover and focus (D10).
          aria-disabled={local ? undefined : true}
          onClick={() => {
            if (local) onOpen()
          }}
        >
          <ToolIcon tool={startup.kind} />
          <span className="workspace-toolbar-label">Orchestrator</span>
        </button>
      </Tooltip>
      {local && (
        <MenuButton
          className="split-btn-menu"
          buttonClassName="split-btn-toggle"
          icon={<ChevronDown size={12} aria-hidden="true" />}
          label="Orchestrator menu"
          menuLabel="Orchestrator"
          testId="toolbar-orchestrator-menu"
          fixed
          align="start"
        >
          {(run) => (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              data-testid="orchestrator-new-conversation"
              onClick={run(onNewConversation)}
            >
              <MessageSquarePlus {...SMALL_ICON} />
              New conversation…
            </button>
          )}
        </MenuButton>
      )}
    </span>
  )
}

export default WorkspaceToolbar
