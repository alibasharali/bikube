import type { SidebarLayout, Theme } from '../../core/settings'
import type { WorkspaceView } from '../../core/workspace-store'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { workspaceDeleteMessage } from '../../core/card-deletes'
import { unsavedFilesLine } from '../../core/editor-sync'
import { keymapAction, terminalShortcut, workspaceShortcut } from '../../core/keymap'
import type { PaletteAction } from '../../core/palette'
import { syncStatusText } from '../../core/sync-status'
import {
  enterWorkspace,
  forgetCards,
  forgetView,
  NO_VIEWS,
  openedCard,
  rememberAgentSetup,
  rememberCard,
  rememberFiles,
  rememberMessages,
  rememberArchitecture,
  rememberGit,
  showsGit,
  architectureChanges,
  showsArchitecture,
  selectWorkspace,
  showsAgentSetup,
  showsFiles,
  showsMessages,
  type ViewMemory,
  type WorkspaceViewEntry,
  type ArchitectureChangesOf
} from '../../core/view-memory'
import { activeTab, workspaceTabs } from '../../core/editor-tabs'
import { nextWaitingCard } from '../../core/waiting'
import { showViewPrompt } from '../../core/view-prompt'
import { noteReopenViews } from './reopen-writer'
import { onReopenedView } from './reopen-views'
import { isReopenPending } from './reopen-pending'
import { onOpenRequest, setLookingAt, waitingQueue } from './attention'
import { startInBackground } from './background-shells'
import { onBoardPalette } from './board-palette'
import { currentPaletteItems, type OpenTerminal } from './palette-input'
import { onBoardOpen } from './board-starts'
import { newShell } from './temporary-shells'
import {
  markCardOpened,
  newOrchestratorConversation,
  removeWorkspace,
  startCard
} from './card-actions'
import { shellCards } from '../../core/workspace-shells'
import { hasOrchestrator, isOrchestratorId, orchestratorId } from '../../core/orchestrator'
import { AGENT_PRESETS, isAgentKind } from '../../core/agent-presets'
import { findTerminal, orchestratorStartupOf } from './orchestrator'
import { workspaceView, type Workspace } from '../../core/workspace-store'
import { cardTerminals, useRunningCount } from './card-terminals'
import {
  focusCardWindow,
  onReturnRequest,
  openCardWindow,
  subscribeCardWindows,
  windowedKey
} from './card-windows'
import { isCardViewAction, runCardViewAction } from './card-view-actions'
import AgentSetupPage from './AgentSetupPage'
import {
  closeActiveTab,
  editorFiles,
  saveActiveTab,
  useDirtyCount,
  useEditorTabs
} from './editor-files'
import { runOpenInEditor } from './editor-view-actions'
import { startEditorChecks } from './editor-checks'
import FileEditorView from './FileEditorView'
import MessageBoardView from './MessageBoardView'
import ArchitectureView from './ArchitectureView'
import { architectureMemory, forgetArchitecture } from './architecture-memory'
import { onShowArchitecture } from './architecture-view'
import GitView from './GitView'
import { forgetGitView, onShowGitView } from './git-view'
import CardView from './CardView'
import CommandPalette from './CommandPalette'
import ConfirmDialog from './ConfirmDialog'
import WorkspaceDialog from './WorkspaceDialog'
import Board from './Board'
import GridView from './GridView'
import EmptyState from './EmptyState'
import SettingsDialog from './SettingsDialog'
import { useHeldNumbers } from './held-numbers'
import { requestNewCard } from './new-card-request'
import { useOpenTerminals } from './open-terminals'
import { noteTerminalShown } from './recent-terminals'
import { useSessionSwitcher } from './session-switcher'
import { closeView, noteViews, type ViewHistory } from '../../core/view-history'
import { currentKeymap, settingsStore, useSettings } from './settings'
import Sidebar from './Sidebar'
import TitleBar from './TitleBar'
import WorkspaceToolbar from './WorkspaceToolbar'
import { useWorkspaceState, workspaceStore } from './store'
import { useSyncStatus } from './sync'
import SidePanel from './SidePanel'
import ViewPrompt from './ViewPrompt'
import ReopenPrompt from './ReopenPrompt'
import { useReopenPrompt } from './reopen-prompt'

/** Shows or hides the side panel, on the board and in every card at once (#55 D3, #57 D3). */
function togglePanel(): void {
  settingsStore.update({ sidePanelOpen: !settingsStore.get().sidePanelOpen })
}

function App(): React.JSX.Element {
  const { workspaces, activeId } = useWorkspaceState()
  const syncStatus = syncStatusText(useSyncStatus())
  const [collapsed, setCollapsed] = useState(false)
  const active = workspaces.find((w) => w.id === activeId) ?? null
  const { sidePanelOpen, viewChosen, defaultView } = useSettings()
  // The first launch asks which view new workspaces start in, before there is any.
  const viewPrompt = showViewPrompt(
    viewChosen,
    workspaces.length,
    window.bikube?.noViewPrompt ?? false
  )
  // Reopen at launch's one-time prompt (#84 D8): autostart shells wait until it is answered.
  const reopenPrompt = useReopenPrompt()
  const launchHeld = reopenPrompt !== null
  // Whether a workspace is active, for the Toggle panel shortcut (#57 D4).
  const hasWorkspace = useRef(false)
  useEffect(() => {
    hasWorkspace.current = active !== null
  })
  // One card open at full size at a time, always one of the active workspace's (#4 D7). Each
  // workspace remembers its view for this run (#31 D19): the card open in it, or its board.
  const [views, setViews] = useState<ViewMemory>(NO_VIEWS)
  // The views each workspace showed, most recent first: a closed one gives way to the one shown
  // before it, as a closed tab does (`view-history.ts`); Back still shows the board.
  const viewHistory = useRef<ViewHistory>({})
  useEffect(() => {
    viewHistory.current = noteViews(viewHistory.current, views)
  }, [views])
  /** What is open now, for `closeTo`; set once everything it names is declared (below). */
  const closeEnv = useRef<{
    isOpen: (workspaceId: string, entry: WorkspaceViewEntry) => boolean
    openTerminal: (workspaceId: string, cardId: string) => void
  }>({ isOpen: () => false, openTerminal: () => {} })
  const closeTo = useCallback((workspaceId: string, closed: string) => {
    const env = closeEnv.current
    const { history, previous } = closeView(viewHistory.current, workspaceId, closed, (entry) =>
      env.isOpen(workspaceId, entry)
    )
    viewHistory.current = history
    setViews((v) =>
      previous === null || previous.kind === 'card'
        ? forgetView(v, workspaceId)
        : previous.kind === 'architecture'
          ? rememberArchitecture(v, workspaceId, architectureMemory(workspaceId).changes)
          : { ...v, [workspaceId]: previous }
    )
    // A terminal opens as from its sidebar row.
    if (previous?.kind === 'card') env.openTerminal(workspaceId, previous.cardId)
  }, [])
  // However the active workspace changed (sidebar, Mod+digit, a workspace created or deleted),
  // it comes back to its card only while that card exists and runs (D19), or is reopened at
  // launch and not started yet, which its view then starts (#84 D3).
  const [entered, setEntered] = useState(activeId)
  const viewsNow = useRef(views)
  useEffect(() => {
    viewsNow.current = views
  })
  if (entered !== activeId) {
    setEntered(activeId)
    if (activeId) {
      const cardIds = active
        ? [
            ...active.cards.map((c) => c.id),
            ...shellCards(active).map((s) => s.id),
            ...(hasOrchestrator(active) ? [orchestratorId(active.id)] : [])
          ]
        : null
      setViews((v) =>
        enterWorkspace(
          v,
          activeId,
          cardIds,
          (id) => cardTerminals().runState(id)?.kind === 'running' || isReopenPending(id)
        )
      )
    }
  }
  // A card is shown in one place at a time (#53 D7): one going to its own window leaves the main
  // window, which shows its board, and its workspace forgets it (D6, #31 D19), so the main window
  // never comes back to it when that window closes (D8).
  const windowed = useSyncExternalStore(subscribeCardWindows, () => windowedKey())
  const [seenWindowed, setSeenWindowed] = useState(windowed)
  if (seenWindowed !== windowed) {
    setSeenWindowed(windowed)
    setViews((v) => forgetCards(v, windowed.split('\n')))
  }
  const openedId = activeId ? openedCard(views, activeId) : null
  // The active workspace shows its Agent setup page (#68 D1, D3), remembered as an open card is.
  const agentSetup = activeId !== null && showsAgentSetup(views, activeId)
  // Workspaces whose Agent setup page is open: listed in the sidebar tree, as a running card is,
  // whatever the workspace shows, until its close button closes it. Runtime only.
  const [openSetups, setOpenSetups] = useState<readonly string[]>([])
  const agentSetupIds = openSetups.filter((id) => workspaces.some((w) => w.id === id))
  const showAgentSetup = useCallback(
    (workspaceId: string) => {
      setOpenSetups((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
      setViews((v) => rememberAgentSetup(v, workspaceId))
    },
    [setViews]
  )
  // From the toolbar's button or the palette (D2): shown in place of the card open in the workspace.
  const openAgentSetup = useCallback(() => {
    if (activeId) showAgentSetup(activeId)
  }, [activeId, showAgentSetup])
  // Its close button: no longer open, and the workspace shows its board.
  const closeAgentSetup = useCallback(() => {
    if (!activeId) return
    setOpenSetups((open) => open.filter((id) => id !== activeId))
    closeTo(activeId, 'agentSetup')
  }, [activeId, closeTo])
  // The Message board (#85 D17): a workspace's view as Agent setup's, beside the side panel, its
  // sidebar row kept through Back and other views until its close button closes it.
  const messagesShown = activeId !== null && showsMessages(views, activeId)
  const [openBoards, setOpenBoards] = useState<readonly string[]>([])
  const messageBoardIds = openBoards.filter((id) => workspaces.some((w) => w.id === id))
  const showMessageBoard = useCallback(
    (workspaceId: string) => {
      setOpenBoards((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
      setViews((v) => rememberMessages(v, workspaceId))
    },
    [setViews]
  )
  const openMessageBoard = useCallback(() => {
    if (activeId) showMessageBoard(activeId)
  }, [activeId, showMessageBoard])
  const closeMessageBoard = useCallback(() => {
    if (!activeId) return
    setOpenBoards((open) => open.filter((id) => id !== activeId))
    closeTo(activeId, 'messages')
  }, [activeId, closeTo])
  // The architecture diagram: a workspace's view beside the side panel, with a card's changelog on
  // it when the Agent tab asked for one. Runtime only: after a restart the board shows.
  const architectureShown = activeId !== null && showsArchitecture(views, activeId)
  const shownChanges = activeId !== null ? architectureChanges(views, activeId) : null
  // Workspaces whose diagram is open: listed in the sidebar tree, as Agent setup is, through Back,
  // opened cards and workspace switches, until its close button closes it. Runtime only.
  const [openDiagrams, setOpenDiagrams] = useState<readonly string[]>([])
  const diagramIds = openDiagrams.filter((id) => workspaces.some((w) => w.id === id))
  const showDiagram = useCallback(
    (workspaceId: string, changes?: ArchitectureChangesOf) => {
      setOpenDiagrams((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
      // Kept apart from the view, which an opened card replaces: its row brings this back.
      architectureMemory(workspaceId).changes = changes
      setViews((v) => rememberArchitecture(v, workspaceId, changes))
    },
    [setViews]
  )
  // The toolbar's button and the palette: the diagram as it was left, a changelog on it included.
  const openArchitecture = useCallback(() => {
    if (activeId) showDiagram(activeId, architectureMemory(activeId).changes)
  }, [activeId, showDiagram])
  const closeArchitecture = useCallback(() => {
    if (!activeId) return
    setOpenDiagrams((open) => open.filter((id) => id !== activeId))
    forgetArchitecture(activeId)
    closeTo(activeId, 'architecture')
  }, [activeId, closeTo])
  useEffect(
    () =>
      onShowArchitecture(({ workspaceId, changes }) => {
        showDiagram(workspaceId, changes)
        if (workspaceId !== workspaceStore.getState().activeId) {
          workspaceStore.selectWorkspace(workspaceId)
        }
      }),
    [showDiagram]
  )
  // The Git view: a workspace's view beside the side panel, its sidebar row kept like the
  // diagram's until its close button. Runtime only.
  const gitShown = activeId !== null && showsGit(views, activeId)
  const [openGits, setOpenGits] = useState<readonly string[]>([])
  const gitIds = openGits.filter((id) => workspaces.some((w) => w.id === id))
  const showGit = useCallback(
    (workspaceId: string) => {
      setOpenGits((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
      setViews((v) => (showsGit(v, workspaceId) ? v : rememberGit(v, workspaceId)))
    },
    [setViews]
  )
  const openGit = useCallback(() => {
    if (activeId) showGit(activeId)
  }, [activeId, showGit])
  const closeGit = useCallback(() => {
    if (!activeId) return
    setOpenGits((open) => open.filter((id) => id !== activeId))
    forgetGitView(activeId)
    closeTo(activeId, 'git')
  }, [activeId, closeTo])
  useEffect(
    () =>
      onShowGitView((workspaceId) => {
        showGit(workspaceId)
        if (workspaceId !== workspaceStore.getState().activeId) {
          workspaceStore.selectWorkspace(workspaceId)
        }
      }),
    [showGit]
  )
  // Reopen at launch's record keeps each workspace's view and open Agent setup and Message board
  // rows (#84 D1.5, #85 D17).
  useEffect(() => noteReopenViews(views, openSetups, openBoards), [views, openSetups, openBoards])
  // What each workspace showed when Bikube quit (#84 D1.5, D9): its view only while it has none
  // yet, so one picked since stays; its Agent setup and Message board rows as they were.
  useEffect(
    () =>
      onReopenedView((reopened) => {
        const { workspaceId } = reopened
        if (reopened.kind === 'agentSetupRow') {
          setOpenSetups((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
          return
        }
        if (reopened.kind === 'messagesRow') {
          setOpenBoards((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
          return
        }
        // A diagram that was in front comes back with its sidebar row.
        if (reopened.view.kind === 'architecture') {
          setOpenDiagrams((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
        }
        if (reopened.view.kind === 'git') {
          setOpenGits((open) => (open.includes(workspaceId) ? open : [...open, workspaceId]))
        }
        setViews((v) =>
          Object.hasOwn(v, workspaceId) ? v : { ...v, [workspaceId]: reopened.view }
        )
      }),
    [setViews]
  )
  // The file editor (#83 D2, D3): each workspace's open files, its view while one is in front.
  const editorTabs = useEditorTabs()
  const filesShown =
    activeId !== null &&
    showsFiles(views, activeId) &&
    workspaceTabs(editorTabs, activeId).tabs.length > 0
  const shownFile = filesShown ? activeTab(editorTabs, activeId) : null
  // A file opened anywhere shows its workspace's editor with its tab in front.
  useEffect(
    () =>
      editorFiles.onShow((workspaceId) => {
        setViews((v) => rememberFiles(v, workspaceId))
        if (workspaceId !== workspaceStore.getState().activeId) {
          workspaceStore.selectWorkspace(workspaceId)
        }
      }),
    [setViews]
  )
  // A file's sidebar row (D4): its workspace active, its tab in front.
  const showFileTab = useCallback(
    (workspaceId: string, tabId: string) => {
      editorFiles.select(workspaceId, tabId)
      setViews((v) => rememberFiles(v, workspaceId))
      if (workspaceId !== activeId) workspaceStore.selectWorkspace(workspaceId)
    },
    [activeId, setViews]
  )
  // The workspace's File editor sidebar row (D4): its editor, the tab in front as it was.
  const showFiles = useCallback(
    (workspaceId: string) => {
      setViews((v) => rememberFiles(v, workspaceId))
      if (workspaceId !== activeId) workspaceStore.selectWorkspace(workspaceId)
    },
    [activeId, setViews]
  )
  // Its ×: every tab closed; with a dirty one the editor shows first, for the question (D12).
  const closeFiles = useCallback(
    (workspaceId: string) => {
      if (editorFiles.dirtyCount(workspaceId) > 0) showFiles(workspaceId)
      editorFiles.askClose(
        workspaceId,
        workspaceTabs(editorFiles.get(), workspaceId).tabs.map((t) => t.id)
      )
    },
    [showFiles]
  )
  // The view's close button (D9): every tab closed, asking for each dirty one first (D12).
  const closeEditor = useCallback(() => {
    if (!activeId) return
    editorFiles.askClose(
      activeId,
      workspaceTabs(editorFiles.get(), activeId).tabs.map((t) => t.id)
    )
  }, [activeId])
  // A workspace's last tab closed (its ×, Close pane, the close button): its board (D14).
  useEffect(
    () =>
      editorFiles.subscribe(() => {
        const shown = viewsNow.current
        for (const id of Object.keys(shown)) {
          if (showsFiles(shown, id) && workspaceTabs(editorFiles.get(), id).tabs.length === 0) {
            closeTo(id, 'files')
          }
        }
      }),
    [closeTo]
  )
  // Open files are checked for changes on disk (D13).
  useEffect(() => startEditorChecks(), [])
  // A deleted workspace's tabs close (D3).
  const workspaceKey = workspaces.map((w) => w.id).join('\n')
  useEffect(() => {
    editorFiles.keep(workspaceKey.split('\n').filter(Boolean))
  }, [workspaceKey])
  // Agent setup has no side panel (D1): Toggle panel does nothing while it is in front.
  const agentSetupShown = useRef(false)
  useEffect(() => {
    agentSetupShown.current = agentSetup
  })
  // The open terminal: one of the board's cards, one of the workspace's shells, or its
  // Orchestrator (#81 D4).
  const openCard = openedId ? ((active && findTerminal(active, openedId)) ?? null) : null
  const openOnBoard =
    openCard !== null && (active?.cards.some((c) => c.id === openCard.id) ?? false)
  // The Orchestrator runs an agent: its title bar shows its agent as a card's does.
  const openIsShell = openCard !== null && !openOnBoard && !isOrchestratorId(openCard.id)
  // The open card or shell goes to its own window, by its shortcut or the palette (#53 D6).
  const openId = openCard?.id ?? null
  const onOpenInWindow = useCallback(() => {
    if (activeId && openId) openCardWindow(activeId, openId)
  }, [activeId, openId])
  // Back, or the open card's shell stopping: the active workspace forgets its card (D19).
  const closeCard = useCallback(() => {
    if (activeId) setViews((v) => forgetView(v, activeId))
  }, [activeId, setViews])
  // Opening a card whose shell isn't running starts it first (#5 D7). A card in its own window
  // has that window brought forward instead, and nothing changes here (#53 D7).
  const onOpenCard = useCallback(
    (cardId: string) => {
      if (!activeId || focusCardWindow(cardId)) return
      startCard(activeId, cardId)
      markCardOpened(activeId, cardId)
      setViews((v) => rememberCard(v, activeId, cardId))
    },
    [activeId, setViews]
  )
  // Selecting a workspace (sidebar or Mod+digit, #31 D18) shows the view it was left in; the
  // active one goes to its board (D19).
  const onSelectWorkspace = useCallback(
    (id: string) => {
      setViews((v) => selectWorkspace(v, activeId, id))
      workspaceStore.selectWorkspace(id)
    },
    [activeId, setViews]
  )
  // A workspace clicked in the sidebar always shows its board: its running cards and shells are
  // listed under it to open directly.
  const onShowBoard = useCallback(
    (id: string) => {
      setViews((v) => forgetView(v, id))
      workspaceStore.selectWorkspace(id)
    },
    [setViews]
  )

  // Notifications skip the card in view, and a clicked one opens its card in its workspace.
  useEffect(() => setLookingAt(openedId), [openedId])
  // A card moved back from its own window opens here, in its workspace.
  useEffect(
    () =>
      onReturnRequest((workspaceId, cardId) => {
        setViews((v) => rememberCard(v, workspaceId, cardId))
        if (workspaceId !== activeId) workspaceStore.selectWorkspace(workspaceId)
      }),
    [activeId, setViews]
  )
  useEffect(
    () =>
      onOpenRequest((workspaceId, cardId) => {
        setViews((v) => rememberCard(v, workspaceId, cardId))
        if (workspaceId !== activeId) workspaceStore.selectWorkspace(workspaceId)
      }),
    [activeId, setViews]
  )

  // New shell (#81 D2): a new temporary `Terminal N` in the active workspace, opened started.
  const openNewShell = useRef(() => {})
  useEffect(() => {
    openNewShell.current = () => {
      const shellId = activeId ? newShell(activeId) : null
      if (shellId) onOpenCard(shellId)
    }
  })

  // A card or shell picked in the palette opens at full size in its workspace, started first when
  // it isn't running, as a click on it does; one in another workspace makes that workspace active,
  // as a clicked notification does (#40 D7). The card already open just stays. One in its own
  // window has that window brought forward, and nothing changes here (#53 D7); Next waiting card
  // opens through this too.
  const onPaletteOpen = useCallback(
    (workspaceId: string, cardId: string) => {
      if (workspaceId === activeId && cardId === openedId) return
      if (focusCardWindow(cardId)) return
      startCard(workspaceId, cardId)
      markCardOpened(workspaceId, cardId)
      setViews((v) => rememberCard(v, workspaceId, cardId))
      if (workspaceId !== activeId) workspaceStore.selectWorkspace(workspaceId)
    },
    [activeId, openedId, setViews]
  )

  // `board open` and `board terminal --show` (#81 D17, D22): the card or shell, already started,
  // opens as a palette pick does, its workspace made active; one in its own window has that window
  // brought forward, its workspace made active here too, and its New mark cleared.
  useEffect(
    () =>
      onBoardOpen((workspaceId, cardId) => {
        if (focusCardWindow(cardId)) {
          markCardOpened(workspaceId, cardId)
          if (workspaceId !== activeId) onSelectWorkspace(workspaceId)
          return
        }
        onPaletteOpen(workspaceId, cardId)
      }),
    [activeId, onPaletteOpen, onSelectWorkspace]
  )

  // Open orchestrator (#81 D6): the active workspace's Orchestrator, started when it isn't running,
  // as a palette pick opens a terminal; nothing in an SSH workspace (D10).
  const openOrchestrator = useRef(() => {})
  useEffect(() => {
    openOrchestrator.current = () => {
      if (active && hasOrchestrator(active)) onPaletteOpen(active.id, orchestratorId(active.id))
    }
  })
  // New conversation… (#81 D11): asks first; the workspace whose Orchestrator it is.
  const [newConversation, setNewConversation] = useState<string | null>(null)

  // Next waiting card (#41 D4, D5): opens as a palette pick does; nothing when none would open.
  const openNextWaiting = useRef(() => {})
  useEffect(() => {
    openNextWaiting.current = () => {
      const next = nextWaitingCard(waitingQueue(), openedId, workspaces)
      if (next) onPaletteOpen(next.workspaceId, next.cardId)
    }
  })
  // The global shortcut brought the window forward (#51 D4): the same, unless a dialog is open.
  useEffect(
    () =>
      window.bikube?.app.onGlobalShow(() => {
        if (!document.querySelector('[aria-modal="true"]')) openNextWaiting.current()
      }),
    []
  )

  // A workspace's autostart shells start the first time it is opened in this run of the app, once
  // Reopen at launch's prompt is answered (#84 D8).
  const autostarted = useRef(new Set<string>())
  useEffect(() => {
    if (launchHeld || !active || autostarted.current.has(active.id)) return
    autostarted.current.add(active.id)
    for (const shell of active.shells) {
      if (shell.autostart && cardTerminals().runState(shell.id)?.kind !== 'running') {
        if (shell.type === 'trigger') startInBackground(active.id, shell.id)
        else startCard(active.id, shell.id)
      }
    }
  }, [active, launchHeld])

  // On macOS the title bar leaves room for the window buttons (main hides the native one).
  const darwin = window.bikube?.platform === 'darwin'

  const [dialog, setDialog] = useState<
    { kind: 'create' } | { kind: 'edit'; id: string } | { kind: 'delete'; id: string } | null
  >(null)
  const onCreateWorkspace = (): void => setDialog({ kind: 'create' })
  const target =
    dialog && dialog.kind !== 'create' ? workspaces.find((w) => w.id === dialog.id) : undefined

  // Settings (#10 D5): from the sidebar, or its shortcut (#31 D5) anywhere. Capture phase, so it
  // works wherever focus is, including a terminal (which swallows the key too).
  const [settingsOpen, setSettingsOpen] = useState(false)
  // The command palette (#40 D1): its shortcut opens it anywhere no other dialog is open, and
  // closes it when it is.
  const [paletteOpen, setPaletteOpen] = useState(false)
  const paletteShown = useRef(false)
  useEffect(() => {
    paletteShown.current = paletteOpen
  }, [paletteOpen])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = keymapAction(event, currentKeymap())
      if (action === 'palette') {
        // Another dialog owns the keyboard (Settings may be recording this very press).
        if (!paletteShown.current && document.querySelector('[aria-modal="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        // A held shortcut's auto-repeat does nothing more (#31 D7).
        if (event.repeat) return
        paletteShown.current = !paletteShown.current
        setPaletteOpen(paletteShown.current)
        return
      }
      // The side panel shows or hides on the board and in every card at once (#55 D3, #57 D4).
      if (action === 'togglePanel') {
        if (!hasWorkspace.current || document.querySelector('[aria-modal="true"]')) return
        if (agentSetupShown.current) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) togglePanel()
        return
      }
      // The card that has waited longest, then the next (#41 D3, D4), unless a dialog is open.
      if (action === 'nextWaiting') {
        if (document.querySelector('[aria-modal="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) openNextWaiting.current()
        return
      }
      if (action !== 'settings' && action !== 'openShell' && action !== 'openOrchestrator') return
      // Another dialog (or Settings itself) owns the keyboard: the shortcut does nothing.
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (action === 'settings') setSettingsOpen(true)
      // A held shortcut's auto-repeat opens nothing more (#31 D7).
      else if (event.repeat) return
      else if (action === 'openOrchestrator') openOrchestrator.current()
      else openNewShell.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // An action picked in the palette (#40 D6) does what its shortcut, button or menu item does. It
  // runs once the palette has closed and given focus back (D8), so a card view action acts in the
  // view as its shortcut would, and a dialog or form it opens keeps the focus.
  const runAction = useRef<(action: PaletteAction) => void>(() => {})
  useEffect(() => {
    runAction.current = (action) => {
      if (isCardViewAction(action.id)) runCardViewAction(action.id)
      else if (action.id === 'togglePanel') togglePanel()
      else if (action.id === 'agentSetup') openAgentSetup()
      else if (action.id === 'messageBoard') openMessageBoard()
      else if (action.id === 'architecture') openArchitecture()
      else if (action.id === 'gitView') openGit()
      // To the column's bottom, as the card menu's move (#6 D8); the card stays open.
      else if (action.id === 'moveCard') {
        if (activeId && openCard && openOnBoard) {
          workspaceStore.moveCard(activeId, openCard.id, action.columnId, Number.POSITIVE_INFINITY)
        }
      }
      // The active workspace's board, its first column's New card form open (D9).
      else if (action.id === 'newCard') {
        if (!activeId) return
        closeCard()
        requestNewCard(activeId)
      } else if (action.id === 'openShell') openNewShell.current()
      else if (action.id === 'openOrchestrator') openOrchestrator.current()
      else if (action.id === 'orchestratorNewConversation') {
        if (active && hasOrchestrator(active)) setNewConversation(active.id)
      } else if (action.id === 'nextWaiting') openNextWaiting.current()
      else if (action.id === 'newWorkspace') setDialog({ kind: 'create' })
      else if (action.id === 'settings') setSettingsOpen(true)
      else if (action.id === 'theme') settingsStore.update({ theme: action.theme })
      else if (action.id === 'appTheme') settingsStore.update({ appTheme: action.appTheme })
      else if (action.id === 'sidebarLayout') settingsStore.update({ sidebarLayout: action.layout })
      // The file editor's rows (#83 D15), for the tab in front of the active workspace.
      else if (action.id === 'saveFile') {
        if (activeId) void saveActiveTab(activeId)
      } else if (action.id === 'closeTab') {
        if (activeId) closeActiveTab(activeId)
      } else if (action.id === 'markdownMode') {
        const tab = activeId ? activeTab(editorFiles.get(), activeId) : null
        if (activeId && tab) editorFiles.setMode(activeId, tab.id, action.mode)
      } else if (action.id === 'toggleWrap') {
        settingsStore.update({ editorWrap: !settingsStore.get().editorWrap })
      } else if (action.id === 'openInEditor') runOpenInEditor()
      else if (action.id === 'switchWorkspace') onSelectWorkspace(action.workspaceId)
      // The active workspace's view; its board shows in it, closing the card open there.
      else if (action.id === 'workspaceView') {
        if (!activeId) return
        workspaceStore.updateWorkspace(activeId, { view: action.view })
        closeCard()
      }
    }
  })
  const pendingAction = useRef<PaletteAction | null>(null)
  useEffect(() => {
    const action = pendingAction.current
    if (paletteOpen || !action) return
    pendingAction.current = null
    runAction.current(action)
  }, [paletteOpen])
  // macOS's application menu (`app-menu.ts`): each item runs as its shortcut or palette row
  // does, and nothing while a dialog has the keyboard.
  useEffect(
    () =>
      window.bikube?.app.onMenu((command) => {
        if (command === 'palette') {
          if (!paletteShown.current && document.querySelector('[aria-modal="true"]')) return
          paletteShown.current = !paletteShown.current
          setPaletteOpen(paletteShown.current)
          return
        }
        if (document.querySelector('[aria-modal="true"]')) return
        const [kind, value] = command.split(':')
        if (kind === 'theme') runAction.current({ id: 'theme', theme: value as Theme })
        else if (kind === 'view') {
          runAction.current({ id: 'workspaceView', view: value as WorkspaceView })
        } else if (kind === 'sidebar') {
          runAction.current({ id: 'sidebarLayout', layout: value as SidebarLayout })
        } else runAction.current({ id: command } as PaletteAction)
      }),
    []
  )
  const onRunAction = useCallback((action: PaletteAction) => {
    pendingAction.current = action
    setPaletteOpen(false)
  }, [])

  // The view the palette's rows are built for: the card or shell open at full size, if any.
  const paletteView: OpenTerminal | null =
    active && openCard
      ? { kind: openOnBoard ? 'card' : 'shell', workspaceId: active.id, cardId: openCard.id }
      : null
  // The workspace whose file editor is in front (#83 D15): its rows and tab actions.
  const editorFor = !openCard && !agentSetup && filesShown ? activeId : null
  // The Message board in front (#85 D17): its Back row, no Message board row.
  const messageBoardFor = !openCard && messagesShown
  const architectureFor = !openCard && architectureShown
  const gitFor = !openCard && gitShown
  const paletteFor = useRef({
    view: paletteView,
    agentSetup,
    editorFor,
    messageBoardFor,
    architectureFor,
    gitFor
  })
  useEffect(() => {
    paletteFor.current = {
      view: paletteView,
      agentSetup,
      editorFor,
      messageBoardFor,
      architectureFor,
      gitFor
    }
  })
  // The Orchestrator's `board palette` (#81 D23): the rows the palette would show now, each run
  // at once exactly as picking it would, whatever the user is looking at.
  useEffect(
    () =>
      onBoardPalette({
        items: () =>
          currentPaletteItems(
            paletteFor.current.view,
            paletteFor.current.agentSetup,
            paletteFor.current.editorFor,
            paletteFor.current.messageBoardFor,
            paletteFor.current.architectureFor,
            paletteFor.current.gitFor
          ),
        run: (action) => runAction.current(action)
      }),
    []
  )

  // Mod+1…9 select the 1st…9th workspace in sidebar order (#31 D18), anywhere no dialog owns the
  // keyboard, swallowed whole even with no workspace at that number; once per press (D7).
  const workspaceIds = workspaces.map((w) => w.id).join('\n')
  useEffect(() => {
    const ids = workspaceIds.split('\n')
    const onKey = (event: KeyboardEvent): void => {
      const number = workspaceShortcut(event, window.bikube?.platform ?? '')
      if (number === null) return
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'keydown' || event.repeat) return
      const id = ids[number - 1]
      if (id) onSelectWorkspace(id)
    }
    const types = ['keydown', 'keypress', 'keyup'] as const
    for (const type of types) window.addEventListener(type, onKey, true)
    return () => {
      for (const type of types) window.removeEventListener(type, onKey, true)
    }
  }, [workspaceIds, onSelectWorkspace])

  // Ctrl+1…9 on macOS (Alt+1…9 elsewhere) open the active workspace's 1st…9th running card or
  // shell in its sidebar tree's order, as a click on its row; swallowed like Mod+1…9.
  const terminals = useOpenTerminals(workspaces)
  const terminalKeys = (activeId ? (terminals.get(activeId) ?? []) : [])
    .map((t) => `${t.workspaceId}\t${t.cardId}`)
    .join('\n')
  useEffect(() => {
    const rows = terminalKeys.split('\n').filter(Boolean)
    const onKey = (event: KeyboardEvent): void => {
      const number = terminalShortcut(event, window.bikube?.platform ?? '')
      if (number === null) return
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'keydown' || event.repeat) return
      const row = rows[number - 1]
      if (!row) return
      const [workspaceId, cardId] = row.split('\t')
      onPaletteOpen(workspaceId, cardId)
    }
    const types = ['keydown', 'keypress', 'keyup'] as const
    for (const type of types) window.addEventListener(type, onKey, true)
    return () => {
      for (const type of types) window.removeEventListener(type, onKey, true)
    }
  }, [terminalKeys, onPaletteOpen])
  const held = useHeldNumbers(window.bikube?.platform ?? '')

  // The terminal in view is the most recent for the switcher and for a close (below).
  useEffect(() => {
    if (openId) noteTerminalShown(openId)
  }, [openId])
  const switcher = useSessionSwitcher({
    workspaces,
    terminals,
    currentId: openId,
    onOpen: onPaletteOpen
  })
  // A closed terminal (its shell ended, Close card, or a temporary shell gone with it) gives way
  // to the one shown before it in its workspace, as a closed tab does; Back still shows the board.
  const openTerminalsRef = useRef(terminals)
  useEffect(() => {
    openTerminalsRef.current = terminals
  })
  const closeToPrevious = useCallback(
    (closedId: string) => {
      if (activeId) closeTo(activeId, `card:${closedId}`)
    },
    [activeId, closeTo]
  )
  // What `closeTo` may go back to: a row still in the sidebar, a file editor with tabs, a
  // terminal still open.
  useEffect(() => {
    closeEnv.current = {
      isOpen: (workspaceId, entry) =>
        entry.kind === 'agentSetup'
          ? openSetups.includes(workspaceId)
          : entry.kind === 'messages'
            ? openBoards.includes(workspaceId)
            : entry.kind === 'architecture'
              ? openDiagrams.includes(workspaceId)
              : entry.kind === 'git'
                ? openGits.includes(workspaceId)
                : entry.kind === 'files'
                  ? workspaceTabs(editorFiles.get(), workspaceId).tabs.length > 0
                  : (openTerminalsRef.current.get(workspaceId) ?? []).some(
                      (t) => t.cardId === entry.cardId && !t.pending
                    ),
      openTerminal: onPaletteOpen
    }
  })
  const onCardClosed = useCallback(() => {
    if (openId) closeToPrevious(openId)
  }, [openId, closeToPrevious])
  // The terminal in view gone from its workspace (a temporary shell removed when it ends).
  const viewed = useRef({ activeId, openedId })
  useEffect(() => {
    viewed.current = { activeId, openedId }
  })
  useEffect(
    () =>
      workspaceStore.subscribe(() => {
        const { activeId: workspaceId, openedId: id } = viewed.current
        const workspace = workspaceStore.getState().workspaces.find((w) => w.id === workspaceId)
        if (workspace && id && !findTerminal(workspace, id)) closeToPrevious(id)
      }),
    [closeToPrevious]
  )

  return (
    <div className={darwin ? 'app app-darwin' : 'app'} data-testid="app">
      <TitleBar
        collapsed={collapsed}
        workspace={active}
        card={active ? openCard : null}
        isShell={openIsShell}
        agentSetup={agentSetup}
        messageBoard={messageBoardFor}
        file={openCard ? null : shownFile}
        onNewShell={() => openNewShell.current()}
        onBack={closeCard}
      />
      <div className="app-body">
        <Sidebar
          workspaces={workspaces}
          activeId={activeId}
          collapsed={collapsed}
          onToggle={() => setCollapsed((c) => !c)}
          onSelect={onShowBoard}
          onAdd={onCreateWorkspace}
          onSettings={() => setSettingsOpen(true)}
          syncStatus={syncStatus}
          openId={openId}
          onOpenTerminal={onPaletteOpen}
          agentSetupIds={agentSetupIds}
          agentSetupShown={agentSetup ? activeId : null}
          onOpenAgentSetup={(id) => {
            showAgentSetup(id)
            if (id !== activeId) workspaceStore.selectWorkspace(id)
          }}
          messageBoards={{
            ids: messageBoardIds,
            shown: messageBoardFor ? activeId : null,
            onOpen: (id) => {
              showMessageBoard(id)
              if (id !== activeId) workspaceStore.selectWorkspace(id)
            }
          }}
          architectures={{
            ids: diagramIds,
            shown: architectureFor ? activeId : null,
            onOpen: (id) => {
              // Its row brings the diagram back as it was left: the changelog on it, its layer,
              // its pan and zoom (`architecture-memory.ts`), like a window from the Dock.
              setViews((v) =>
                showsArchitecture(v, id)
                  ? v
                  : rememberArchitecture(v, id, architectureMemory(id).changes)
              )
              if (id !== activeId) workspaceStore.selectWorkspace(id)
            }
          }}
          gits={{
            ids: gitIds,
            shown: gitFor ? activeId : null,
            onOpen: (id) => {
              showGit(id)
              if (id !== activeId) workspaceStore.selectWorkspace(id)
            }
          }}
          editorTabs={editorTabs}
          filesShown={shownFile ? activeId : null}
          onOpenFiles={showFiles}
          onCloseFiles={closeFiles}
          onOpenFileTab={showFileTab}
          fileShownId={shownFile?.id ?? null}
          heldNumbers={held}
        />
        <main className="main">
          {active && openCard ? (
            <CardView
              key={openCard.id}
              card={openCard}
              workspaceId={active.id}
              onBack={closeCard}
              onClosed={onCardClosed}
              onOpenInWindow={onOpenInWindow}
              onOpenShell={onOpenCard}
            />
          ) : active && agentSetup ? (
            // A full page in the main area, with no side panel (#68 D1).
            <AgentSetupPage
              key={active.id}
              workspace={active}
              onBack={closeCard}
              onClose={closeAgentSetup}
            />
          ) : active && messagesShown ? (
            // The Message board in place of the board, the side panel beside it (#85 D17).
            <div className="board-layout">
              <div className="board-main">
                <MessageBoardView
                  key={active.id}
                  workspace={active}
                  onBack={closeCard}
                  onClose={closeMessageBoard}
                  onOpenTerminal={(cardId) => onPaletteOpen(active.id, cardId)}
                />
              </div>
              {sidePanelOpen && (
                <SidePanel
                  folder={active.directory}
                  ssh={active.host !== undefined}
                  workspaceId={active.id}
                  onOpenShell={onOpenCard}
                />
              )}
            </div>
          ) : active && gitShown ? (
            // The Git view in place of the board, the side panel beside it.
            <div className="board-layout">
              <div className="board-main">
                <GitView
                  key={active.id}
                  workspace={active}
                  onBack={closeCard}
                  onClose={closeGit}
                  onNewTerminal={() => openNewShell.current()}
                />
              </div>
              {sidePanelOpen && (
                <SidePanel
                  folder={active.directory}
                  ssh={active.host !== undefined}
                  workspaceId={active.id}
                  onOpenShell={onOpenCard}
                />
              )}
            </div>
          ) : active && architectureShown ? (
            // The architecture diagram in place of the board, the side panel beside it.
            <div className="board-layout">
              <div className="board-main">
                <ArchitectureView
                  key={active.id}
                  workspace={active}
                  changes={shownChanges}
                  onChanges={(changes) => showDiagram(active.id, changes ?? undefined)}
                  onBack={closeCard}
                  onClose={closeArchitecture}
                  onOpenTerminal={(cardId) => onPaletteOpen(active.id, cardId)}
                />
              </div>
              {sidePanelOpen && (
                <SidePanel
                  folder={active.directory}
                  ssh={active.host !== undefined}
                  workspaceId={active.id}
                  onOpenShell={onOpenCard}
                />
              )}
            </div>
          ) : active && filesShown ? (
            // The editor in place of the board, the side panel beside it (#83 D2, D8).
            <div className="board-layout">
              <div className="board-main">
                <FileEditorView
                  key={active.id}
                  workspace={active}
                  onBack={closeCard}
                  onClose={closeEditor}
                />
              </div>
              {sidePanelOpen && (
                <SidePanel
                  folder={active.directory}
                  ssh={active.host !== undefined}
                  workspaceId={active.id}
                  onOpenShell={onOpenCard}
                />
              )}
            </div>
          ) : active ? (
            // The side panel beside the board shows the workspace's folder (#57 D1, D2), from the
            // window's top; the toolbar and the board share the column left of it.
            <div className="board-layout">
              <div className="board-main">
                <WorkspaceToolbar
                  workspace={active}
                  onAgentSetup={openAgentSetup}
                  onMessageBoard={openMessageBoard}
                  onArchitecture={openArchitecture}
                  onGit={openGit}
                  onEdit={() => setDialog({ kind: 'edit', id: active.id })}
                  onDelete={() => setDialog({ kind: 'delete', id: active.id })}
                  onNewShell={() => openNewShell.current()}
                  onOrchestrator={() => openOrchestrator.current()}
                  onNewConversation={() => setNewConversation(active.id)}
                />
                {workspaceView(active, defaultView) === 'grid' ? (
                  <GridView key={active.id} workspace={active} onOpenCard={onOpenCard} />
                ) : (
                  <Board key={active.id} workspace={active} onOpenCard={onOpenCard} />
                )}
              </div>
              {sidePanelOpen && (
                <SidePanel
                  folder={active.directory}
                  ssh={active.host !== undefined}
                  workspaceId={active.id}
                  onOpenShell={onOpenCard}
                />
              )}
            </div>
          ) : (
            <EmptyState onCreateWorkspace={onCreateWorkspace} />
          )}
        </main>
      </div>
      {paletteOpen && (
        <CommandPalette
          open={paletteView}
          agentSetup={agentSetup}
          editorFor={editorFor}
          messageBoard={messageBoardFor}
          architecture={architectureFor}
          git={gitFor}
          onClose={() => setPaletteOpen(false)}
          onOpenTerminal={(row) => onPaletteOpen(row.workspaceId, row.cardId)}
          onOpenFile={(row) => showFileTab(row.workspaceId, row.tabId)}
          onRunAction={onRunAction}
        />
      )}
      {switcher}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      {viewPrompt && <ViewPrompt />}
      {reopenPrompt && !viewPrompt && <ReopenPrompt counts={reopenPrompt} />}
      {dialog?.kind === 'create' && (
        <WorkspaceDialog workspace={null} workspaces={workspaces} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'edit' && target && (
        <WorkspaceDialog
          workspace={target}
          workspaces={workspaces}
          onClose={() => setDialog(null)}
        />
      )}
      {newConversation !== null && (
        <ConfirmDialog
          title="New conversation"
          message={`Start a new orchestrator conversation? The current one is kept by ${agentName(newConversation)} but the orchestrator won’t resume it.`}
          confirmLabel="New conversation"
          confirmTestId="confirm-new-conversation"
          onCancel={() => setNewConversation(null)}
          onConfirm={() => {
            const workspaceId = newConversation
            setNewConversation(null)
            newOrchestratorConversation(workspaceId, (id) => {
              if (workspaceStore.getState().activeId === workspaceId) onOpenCard(id)
              else onPaletteOpen(workspaceId, id)
            })
          }}
        />
      )}
      {dialog?.kind === 'delete' && target && (
        <DeleteWorkspaceDialog
          workspace={target}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            removeWorkspace(target)
            setDialog(null)
          }}
        />
      )}
    </div>
  )
}

/**
 * The name of the agent the workspace's Orchestrator runs (or ran) in New conversation's question
 * (#81 D7, D11), which the setting may no longer name.
 */
function agentName(workspaceId: string): string {
  const { kind } = orchestratorStartupOf(orchestratorId(workspaceId))
  if (kind === 'claude') return 'Claude Code'
  return isAgentKind(kind) ? AGENT_PRESETS[kind].label : 'its agent'
}

/** The workspace delete confirmation; its running count follows cards that exit meanwhile (D15). */
function DeleteWorkspaceDialog({
  workspace,
  onConfirm,
  onCancel
}: {
  workspace: Workspace
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element {
  const running = useRunningCount(workspace.cards)
  // Its open files' unsaved edits go with it (#83 D12).
  const unsaved = unsavedFilesLine(useDirtyCount(workspace.id))
  return (
    <ConfirmDialog
      title="Delete workspace"
      message={workspaceDeleteMessage(
        workspace.name,
        running,
        workspace.cards.filter((c) => c.worktree).length
      )}
      detail={unsaved ?? undefined}
      confirmLabel="Delete"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

export default App
