import AgentsButton from './AgentsButton'
import NotificationBell from './NotificationBell'
import { GitBranch, PanelLeftClose, PanelLeftOpen, Plus, Server, Settings } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hoverHalf } from '../../core/card-drops'
import {
  keyMoveIndex,
  nearestWorkspaceHover,
  workspaceDropIndex,
  workspaceMoveKey,
  type WorkspaceHover
} from '../../core/workspace-drops'
import { isAgentRow, sidebarSections } from '../../core/sidebar-sections'
import { waitingCounts, waitingTooltip } from '../../core/waiting'
import type { Workspace } from '../../core/workspace-store'
import { useWaitingQueue } from './attention'
import { useBranch } from './branches'
import { useClaudeCodeTerminals } from './card-terminals'
import type { HeldNumbers } from './held-numbers'
import { useOpenTerminals } from './open-terminals'
import { useSettings } from './settings'
import SidebarAgents, { SidebarAgentIcons } from './SidebarAgents'
import { useGroupStamps } from './status-times'
import { workspaceStore } from './store'
import UpdateButton from './UpdateButton'
import { ICON, SMALL_ICON } from './icons'
import {
  WORKSPACE_DRAG_TYPE,
  draggedWorkspace,
  endWorkspaceDrag,
  startWorkspaceDrag
} from './workspace-drag'
import WorkspaceBadge from './WorkspaceBadge'
import WorkspaceTerminals from './WorkspaceTerminals'
import { workspaceTabs, type EditorTabsMemory } from '../../core/editor-tabs'

interface SidebarProps {
  workspaces: Workspace[]
  activeId: string | null
  collapsed: boolean
  onToggle: () => void
  onSelect: (id: string) => void
  onAdd: () => void
  /** Opens the Settings dialog (#10 D5). */
  onSettings: () => void
  /** The sync status line (#13 D13), or null when sync is off. */
  syncStatus: string | null
  /** The card or shell open at full size in the active workspace, or null. */
  openId: string | null
  /** Opens a running card or shell from its workspace's tree. */
  onOpenTerminal: (workspaceId: string, cardId: string) => void
  /** The workspaces whose view is their Agent setup page, each with its row (#68 D3). */
  agentSetupIds: readonly string[]
  /** The workspace whose Agent setup page is on screen, its row marked current. */
  agentSetupShown: string | null
  /** Shows workspace `id`'s Agent setup page, from its row. */
  onOpenAgentSetup: (id: string) => void
  /**
   * The workspaces whose Message board is open, each with its row (#85 D17), the one on screen
   * marked current, and what shows one from its row.
   */
  messageBoards?: { ids: readonly string[]; shown: string | null; onOpen: (id: string) => void }
  /** The workspaces whose architecture diagram is open, the one in front, and what shows one. */
  architectures?: { ids: readonly string[]; shown: string | null; onOpen: (id: string) => void }
  /** The workspaces whose Git view is open, the one in front, and what shows one. */
  gits?: { ids: readonly string[]; shown: string | null; onOpen: (id: string) => void }
  /** The numbers a held modifier would pick with a digit, shown on the rows. */
  heldNumbers: HeldNumbers
  /** Every workspace's open files (#83 D3), each a row under its workspace (D4). */
  editorTabs: EditorTabsMemory
  /** The workspace whose file editor is on screen, its row marked current; null while none. */
  filesShown: string | null
  /** Shows a file's tab in its workspace's editor, from its own row (A row per file). */
  onOpenFileTab: (workspaceId: string, tabId: string) => void
  /** The tab in front while the editor shows, for A row per file's current row. */
  fileShownId: string | null
  /** Shows a workspace's file editor, from its row. */
  onOpenFiles: (workspaceId: string) => void
  /** Closes every file open in a workspace's editor, from its row's ×. */
  onCloseFiles: (workspaceId: string) => void
}

/**
 * The workspace list as a tree: under each workspace its running cards and shells
 * (`WorkspaceTerminals`); in Split (#79), only its plain terminals, its agents in `SidebarAgents`,
 * or collapsed as `SidebarAgentIcons` after the badges. A workspace row's click or Enter shows its board; dragging it, or Alt+Up/Down while it has focus, moves it to
 * another place, with a line showing where it would land (#32 D4, D5).
 */
function Sidebar({
  workspaces,
  activeId,
  collapsed,
  onToggle,
  onSelect,
  onAdd,
  onSettings,
  syncStatus,
  openId,
  onOpenTerminal,
  agentSetupIds,
  agentSetupShown,
  onOpenAgentSetup,
  messageBoards,
  architectures,
  gits,
  editorTabs,
  filesShown,
  onOpenFiles,
  onCloseFiles,
  onOpenFileTab,
  fileShownId,
  heldNumbers
}: SidebarProps): React.JSX.Element {
  // Where a workspace dragged over the list would land (#32 D4), or null.
  const [dropAt, setDropAt] = useState<{ workspaceId: string; index: number } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const dragActive = useRef<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // The row a keyboard move just moved: it takes focus back once it has re-rendered (D5).
  const focusAfterMove = useRef<string | null>(null)
  const ids = workspaces.map((w) => w.id)
  const queue = useWaitingQueue()
  const waiting = useMemo(() => waitingCounts(queue, workspaces), [queue, workspaces])
  const terminals = useOpenTerminals(workspaces)
  // D2's rule 2: a card or shell whose main pane runs Claude Code now is an agent row too.
  const claudeCode = useClaudeCodeTerminals()
  // Split (#79 D3): agent rows leave their workspace for the Agents section below; collapsed,
  // they are icons after the badges (D7).
  const { sidebarLayout, sidebarFiles } = useSettings()
  const split = sidebarLayout === 'split'
  const rows = useMemo(
    () => workspaces.flatMap((w) => terminals.get(w.id) ?? []),
    [workspaces, terminals]
  )
  // When each running row's group last changed (D6), kept in either layout.
  const stamps = useGroupStamps(rows)
  const sections = useMemo(
    () =>
      sidebarSections(
        rows,
        split ? (row) => isAgentRow(row, claudeCode.has(row.cardId)) : () => false,
        activeId
      ),
    [rows, split, activeId, claudeCode]
  )
  const numbers = heldNumbers === 'terminal' ? sections.numbers : null

  useLayoutEffect(() => {
    const id = focusAfterMove.current
    if (id === null) return
    focusAfterMove.current = null
    listRef.current
      ?.querySelector<HTMLElement>(`[data-workspace-id="${CSS.escape(id)}"] .workspace-item`)
      ?.focus()
  })

  // A drag that ends anywhere (dropped, cancelled with Esc or outside) clears the line.
  useEffect(() => {
    const clear = (): void => setDropAt(null)
    document.addEventListener('dragend', clear)
    document.addEventListener('drop', clear)
    return () => {
      document.removeEventListener('dragend', clear)
      document.removeEventListener('drop', clear)
    }
  }, [])

  /** Alt+Up/Down moves the focused row one place; at an end nothing happens (#32 D5). */
  const onKeyDown = (e: React.KeyboardEvent, workspaceId: string): void => {
    const direction = workspaceMoveKey(e)
    if (!direction) return
    e.preventDefault()
    const index = keyMoveIndex(ids, workspaceId, direction)
    if (index === null) return
    focusAfterMove.current = workspaceId
    if (!workspaceStore.moveWorkspace(workspaceId, index).ok) focusAfterMove.current = null
  }

  const onDragStart = (e: React.DragEvent, workspaceId: string): void => {
    e.dataTransfer.setData(WORKSPACE_DRAG_TYPE, workspaceId)
    e.dataTransfer.effectAllowed = 'move'
    startWorkspaceDrag(workspaceId)
    dragActive.current = workspaceId
    // Dim after the browser has taken the drag image from the undimmed row.
    setTimeout(() => setDragging(dragActive.current), 0)
  }

  const onDragEnd = (): void => {
    dragActive.current = null
    endWorkspaceDrag()
    setDragging(null)
  }

  /** The drop position for a workspace dragged over the list, or null for any other drag. */
  const dropTarget = (e: React.DragEvent): { workspaceId: string; index: number } | null => {
    const dragged = draggedWorkspace(e.dataTransfer)
    if (!dragged) return null
    const row = (e.target as Element).closest<HTMLElement>('[data-workspace-id]')
    const hovered = row?.dataset.workspaceId
    let over: WorkspaceHover | 'bottom'
    if (row && hovered && ids.includes(hovered)) {
      const box = row.getBoundingClientRect()
      over = { workspaceId: hovered, half: hoverHalf(e.clientY, box.top, box.height) }
    } else {
      // In a gap between rows: the nearest row decides; below the last, the bottom.
      const rows = Array.from(
        e.currentTarget.querySelectorAll<HTMLElement>('[data-workspace-id]')
      ).map((r) => {
        const box = r.getBoundingClientRect()
        return { workspaceId: r.dataset.workspaceId ?? '', top: box.top, height: box.height }
      })
      over = nearestWorkspaceHover(rows, e.clientY)
    }
    return { workspaceId: dragged, index: workspaceDropIndex(ids, dragged, over) }
  }

  const onDragOver = (e: React.DragEvent): void => {
    const target = dropTarget(e)
    if (!target) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (target.workspaceId !== dropAt?.workspaceId || target.index !== dropAt.index) {
      setDropAt(target)
    }
  }

  const onDragLeave = (e: React.DragEvent): void => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
  }

  const onDrop = (e: React.DragEvent): void => {
    const target = dropTarget(e)
    if (!target) return
    e.preventDefault()
    setDropAt(null)
    endWorkspaceDrag()
    workspaceStore.moveWorkspace(target.workspaceId, target.index)
  }

  // The line goes above the row at the drop position, counted without the dragged row, or
  // below the last row.
  const others = dropAt ? workspaces.filter((w) => w.id !== dropAt.workspaceId) : workspaces
  const lineBefore = dropAt && others[dropAt.index]?.id
  const lineAfter = dropAt && !lineBefore ? workspaces[workspaces.length - 1]?.id : undefined

  return (
    <nav
      className={collapsed ? 'sidebar sidebar-collapsed' : 'sidebar'}
      data-testid="sidebar"
      data-collapsed={collapsed}
      aria-label="Workspaces"
    >
      <div className="sidebar-header">
        <button
          type="button"
          className="icon-btn"
          data-testid="sidebar-toggle"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          {collapsed ? <PanelLeftOpen {...ICON} /> : <PanelLeftClose {...ICON} />}
        </button>
        {!collapsed && <span className="sidebar-title">Workspaces</span>}
        {/* Expanded, the bell is in the title bar above, beside the window buttons. */}
        {collapsed && <AgentsButton />}
        {collapsed && <NotificationBell />}
        <button
          type="button"
          className="icon-btn"
          data-testid="workspace-add"
          aria-label="Create workspace"
          title="Create workspace"
          onClick={onAdd}
        >
          <Plus {...ICON} />
        </button>
      </div>
      <ul
        ref={listRef}
        className={
          // Capped at half only while something follows it: collapsed, the agent icons (#79 D3).
          split && (!collapsed || sections.agents.length > 0)
            ? 'workspace-list workspace-list-split'
            : 'workspace-list'
        }
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {workspaces.map((w, index) => {
          const active = w.id === activeId
          const count = waiting.get(w.id) ?? 0
          // Its agents aren't under it in Split, so the dot shows expanded too (#79 D8).
          const dot = collapsed || split ? count : 0
          return (
            <li
              key={w.id}
              className={dragging === w.id ? 'workspace-row workspace-dragging' : 'workspace-row'}
              data-workspace-id={w.id}
              data-drop={w.id === lineBefore ? 'before' : w.id === lineAfter ? 'after' : undefined}
            >
              <div className="workspace-head">
                <button
                  type="button"
                  className={active ? 'workspace-item active' : 'workspace-item'}
                  data-testid="workspace-item"
                  aria-current={active ? 'true' : undefined}
                  aria-label={
                    collapsed
                      ? count > 0
                        ? `${w.name}, ${waitingTooltip(count)}`
                        : w.name
                      : undefined
                  }
                  title={
                    collapsed
                      ? w.name
                      : w.host === undefined
                        ? w.directory
                        : `${w.host}:${w.directory}`
                  }
                  draggable
                  onDragStart={(e) => onDragStart(e, w.id)}
                  onDragEnd={onDragEnd}
                  onClick={() => onSelect(w.id)}
                  onKeyDown={(e) => onKeyDown(e, w.id)}
                >
                  {/* Collapsed, the tree is hidden: the badge's dot counts what waits. */}
                  <WorkspaceBadge
                    workspace={w}
                    waiting={dot}
                    number={heldNumbers === 'workspace' && index < 9 ? index + 1 : null}
                  />
                  {!collapsed && <WorkspaceName workspace={w} />}
                  {!collapsed && dot > 0 && (
                    <span className="visually-hidden">, {waitingTooltip(dot)}</span>
                  )}
                  {!collapsed && w.host !== undefined && (
                    <Server className="workspace-ssh" {...SMALL_ICON} />
                  )}
                </button>
              </div>
              {!collapsed && (
                <WorkspaceTerminals
                  terminals={sections.nested.get(w.id) ?? []}
                  currentId={active ? openId : null}
                  onOpen={onOpenTerminal}
                  agentSetup={
                    agentSetupIds.includes(w.id)
                      ? {
                          current: agentSetupShown === w.id,
                          onOpen: () => onOpenAgentSetup(w.id)
                        }
                      : null
                  }
                  messageBoard={
                    messageBoards?.ids.includes(w.id)
                      ? {
                          current: messageBoards.shown === w.id,
                          onOpen: () => messageBoards.onOpen(w.id)
                        }
                      : null
                  }
                  architecture={
                    architectures?.ids.includes(w.id)
                      ? {
                          current: architectures.shown === w.id,
                          onOpen: () => architectures.onOpen(w.id)
                        }
                      : null
                  }
                  git={
                    gits?.ids.includes(w.id)
                      ? { current: gits.shown === w.id, onOpen: () => gits.onOpen(w.id) }
                      : null
                  }
                  numbers={numbers}
                  files={{
                    workspaceId: w.id,
                    count: workspaceTabs(editorTabs, w.id).tabs.length,
                    current: filesShown === w.id,
                    onOpen: () => onOpenFiles(w.id),
                    onClose: () => onCloseFiles(w.id)
                  }}
                  fileTabs={
                    sidebarFiles === 'each'
                      ? {
                          workspaceId: w.id,
                          tabs: workspaceTabs(editorTabs, w.id).tabs,
                          folder: w.directory,
                          currentId: filesShown === w.id ? fileShownId : null,
                          onOpen: (tabId) => onOpenFileTab(w.id, tabId)
                        }
                      : null
                  }
                />
              )}
            </li>
          )
        })}
      </ul>
      {split && !collapsed && (
        <SidebarAgents
          groups={sections.agents}
          workspaces={workspaces}
          activeId={activeId}
          openId={openId}
          onOpen={onOpenTerminal}
          numbers={numbers}
          stamps={stamps}
        />
      )}
      {split && collapsed && sections.agents.length > 0 && (
        <SidebarAgentIcons
          groups={sections.agents}
          workspaces={workspaces}
          activeId={activeId}
          openId={openId}
          onOpen={onOpenTerminal}
          numbers={numbers}
        />
      )}
      <div className="sidebar-footer">
        <UpdateButton collapsed={collapsed} />
        {!collapsed && syncStatus !== null && (
          <p className="sidebar-sync" data-testid="sync-status">
            {syncStatus}
          </p>
        )}
        <button
          type="button"
          className="sidebar-settings"
          data-testid="settings-open"
          aria-label={collapsed ? 'Settings' : undefined}
          title={collapsed ? 'Settings' : undefined}
          onClick={onSettings}
        >
          <Settings className="sidebar-settings-icon" {...ICON} />
          {!collapsed && <span>Settings</span>}
        </button>
      </div>
    </nav>
  )
}

/** A workspace's name, and under it the branch its folder is on (local git repositories only). */
function WorkspaceName({ workspace }: { workspace: Workspace }): React.JSX.Element {
  const branch = useBranch(workspace.host === undefined ? workspace.directory : null)
  return (
    <span className="workspace-text">
      <span className="workspace-name">{workspace.name}</span>
      {branch && (
        <span className="workspace-branch" data-testid="workspace-branch">
          <GitBranch {...SMALL_ICON} />
          <span>{branch}</span>
        </span>
      )}
    </span>
  )
}

export default Sidebar
