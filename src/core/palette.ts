/**
 * The command palette's rows and matching (#40 D3–D6): card and shell rows from the workspace
 * state, the actions that apply now, and the fuzzy matcher. Plain TS with no DOM, Electron or Node
 * imports: the renderer runs it.
 */
import { ACTIVITY_LABELS, type Activity } from './activity'
import { APP_THEMES, type AppThemeId } from './app-themes'
import { SHORTCUT_LABELS, type Keymap } from './keymap'
import type { Editor, SidebarLayout, Theme } from './settings'
import { baseName, type EditorTabsMemory } from './editor-tabs'
import { openInEditorLabel } from './open-in-editor'
import { MAX_PANES } from './split-tree'
import { nextWaitingCard } from './waiting'
import { shellCards } from './workspace-shells'
import {
  cardsInColumn,
  workspaceView,
  type Workspace,
  type WorkspaceState,
  type WorkspaceView
} from './workspace-store'

const PREFIX_SCORE = 4
const WORD_START_SCORE = 3
const CONTIGUOUS_SCORE = 2
const SCATTERED_SCORE = 1

const isWordChar = (c: string): boolean => /[\p{L}\p{N}]/u.test(c)

function isSubsequence(term: string, text: string): boolean {
  let at = 0
  for (let i = 0; i < text.length && at < term.length; i++) {
    if (text[i] === term[at]) at++
  }
  return at === term.length
}

function startsAtWordStart(term: string, text: string): boolean {
  for (let i = text.indexOf(term); i !== -1; i = text.indexOf(term, i + 1)) {
    if (i === 0 || !isWordChar(text[i - 1])) return true
  }
  return false
}

function termScore(term: string, text: string, primary: string): number | null {
  if (!isSubsequence(term, text)) return null
  if (primary.startsWith(term)) return PREFIX_SCORE
  if (startsAtWordStart(term, text)) return WORD_START_SCORE
  if (text.includes(term)) return CONTIGUOUS_SCORE
  return SCATTERED_SCORE
}

/**
 * How well `query` matches a row (D4), or null when it doesn't: the trimmed query is split on
 * spaces into terms, each of which must be a case-insensitive subsequence of `searchable`; the
 * score is the sum of each term's best: a prefix of `primary` (the title or label) > starting at a
 * word start in `searchable` > contiguous > scattered. An empty query matches with 0.
 */
export function matchScore(query: string, searchable: string, primary: string): number | null {
  const text = searchable.toLowerCase()
  const title = primary.toLowerCase()
  let total = 0
  for (const term of query.toLowerCase().split(' ')) {
    if (!term) continue
    const score = termScore(term, text, title)
    if (score === null) return null
    total += score
  }
  return total
}

/** A card's or shell's live status as the renderer tracks it (see `CardStatus`). */
export interface RowStatus {
  /** `Running`, `Stopped`, `SSH failed: …` or `Couldn't start: …`. */
  label: string
  activity?: Activity
}

/** A card or shell row (D3). */
export interface TerminalRow {
  kind: 'card' | 'shell'
  workspaceId: string
  /** The card's id, or the shell's. */
  cardId: string
  /** The card's title or shell's name. */
  title: string
  workspaceName: string
  /** The card's worktree branch, when it has one. */
  branch?: string
  statusLabel: string
  /** The activity pill's text (`Working`, `Waiting for you`, `Needs your answer`) when set. */
  activityText?: string
}

/** An open file's row (#83 D15): its tab, by the file's name, with its workspace. */
export interface FileRow {
  kind: 'file'
  workspaceId: string
  /** The tab's id, the file's absolute real path. */
  tabId: string
  /** The file's name. */
  title: string
  workspaceName: string
}

/** What an action row does when run (D6). */
export type PaletteAction =
  | { id: 'back' }
  | { id: 'splitRight' }
  | { id: 'splitDown' }
  | { id: 'closePane' }
  | { id: 'closeCard' }
  | { id: 'togglePanel' }
  | { id: 'find' }
  | { id: 'copyCommandOutput' }
  | { id: 'moveCard'; columnId: string }
  | { id: 'newCard' }
  | { id: 'openShell' }
  | { id: 'openOrchestrator' }
  | { id: 'orchestratorNewConversation' }
  | { id: 'nextWaiting' }
  | { id: 'zoomPane' }
  | { id: 'focusNextPane' }
  | { id: 'focusPreviousPane' }
  | { id: 'equalizePanes' }
  | { id: 'renameCard' }
  | { id: 'openInWindow' }
  | { id: 'editDescription' }
  | { id: 'newWorkspace' }
  | { id: 'settings' }
  | { id: 'theme'; theme: Theme }
  | { id: 'appTheme'; appTheme: AppThemeId }
  | { id: 'switchWorkspace'; workspaceId: string }
  | { id: 'workspaceView'; view: WorkspaceView }
  | { id: 'agentSetup' }
  | { id: 'messageBoard' }
  | { id: 'architecture' }
  | { id: 'gitView' }
  | { id: 'sidebarLayout'; layout: SidebarLayout }
  | { id: 'saveFile' }
  | { id: 'closeTab' }
  | { id: 'markdownMode'; mode: 'preview' | 'edit' }
  | { id: 'toggleWrap' }
  | { id: 'openInEditor' }

/** An action row (D6): its label and, when it has one, its shortcut as D7 text. */
export interface ActionRow {
  kind: 'action'
  action: PaletteAction
  label: string
  shortcut?: string
}

export type PaletteRow = TerminalRow | FileRow | ActionRow

/** The palette's sections, in D2's order, the open files after the shells (#83 D15). */
export interface PaletteItems {
  cards: TerminalRow[]
  shells: TerminalRow[]
  files: FileRow[]
  actions: ActionRow[]
}

/** The file editor's view in front of the active workspace (#83 D15). */
export interface EditorViewInput {
  /** A Markdown tab's mode, null for any other file. */
  markdown: 'preview' | 'edit' | null
  /** Whether the tab in front shows text, where Find searches. */
  text: boolean
}

/** The card or shell open at full size. */
export interface OpenView {
  kind: 'card' | 'shell'
  workspaceId: string
  cardId: string
  /** Whether its main shell runs. */
  running: boolean
  /** Its panes, the main one included. */
  paneCount: number
  /** Whether the focused pane is an extra pane (not the main one). */
  extraPaneFocused: boolean
  /** Whether the focused pane has a terminal screen to search (Find does nothing without, #35 D12). */
  focusedPaneHasScreen: boolean
  /** Whether the view shows only its focused pane (#48 D1). */
  zoomed?: boolean
}

export interface PaletteInput {
  state: WorkspaceState
  /** The live status of a card or shell by id. */
  status: (cardId: string) => RowStatus
  /** The card or shell open at full size, or null on the board or Agent setup. */
  view: OpenView | null
  /** Whether the active workspace shows its Agent setup page (#68 D3). */
  agentSetup?: boolean
  /** Whether the active workspace shows its Message board (#85 D17). */
  messageBoard?: boolean
  /** Whether the active workspace shows its architecture diagram. */
  architecture?: boolean
  /** Whether the active workspace shows its Git view. */
  git?: boolean
  theme: Theme
  /** The current app theme (#64 D9). */
  appTheme: AppThemeId
  /** Settings' Default view, which a workspace without its own follows. */
  defaultView: WorkspaceView
  /** Settings' Sidebar layout (#79 D1): the palette offers the other one. */
  sidebarLayout: SidebarLayout
  keymap: Keymap
  platform: string
  /** The waiting cards' and shells' ids, oldest first (#41 D2). */
  waiting: readonly string[]
  /**
   * The active workspace's Orchestrator (#81 D5, D10): absent when it has none (an SSH workspace),
   * `conversation` once it has one to start anew.
   */
  orchestrator?: { conversation: boolean }
  /** Every workspace's open files (#83 D3), each a row; none when absent. */
  files?: EditorTabsMemory
  /** The file editor's view, while it is in front of the active workspace (#83 D15). */
  editor?: EditorViewInput
  /** Settings > Editor, which Open in <editor> runs (#83 D5); VS Code when absent. */
  externalEditor?: Editor
}

const THEME_LABELS: Record<Theme, string> = { system: 'System', dark: 'Dark', light: 'Light' }
const THEME_ORDER: Theme[] = ['system', 'dark', 'light']
const WORKSPACE_SHORTCUTS = 9

/** The workspaces in D5's order: the active one first, then the others in sidebar order. */
function workspaceOrder(state: WorkspaceState): Workspace[] {
  const active = state.workspaces.filter((w) => w.id === state.activeId)
  return [...active, ...state.workspaces.filter((w) => w.id !== state.activeId)]
}

function terminalRow(
  kind: TerminalRow['kind'],
  workspace: Workspace,
  cardId: string,
  title: string,
  branch: string | undefined,
  status: RowStatus
): TerminalRow {
  return {
    kind,
    workspaceId: workspace.id,
    cardId,
    title,
    workspaceName: workspace.name,
    ...(branch !== undefined && { branch }),
    statusLabel: status.label,
    ...(status.activity && { activityText: ACTIVITY_LABELS[status.activity] })
  }
}

function cardRows(input: PaletteInput, order: Workspace[]): TerminalRow[] {
  return order.flatMap((w) =>
    w.columns.flatMap((column) =>
      cardsInColumn(w, column.id).map((c) =>
        terminalRow('card', w, c.id, c.title, c.worktree?.branch, input.status(c.id))
      )
    )
  )
}

function shellRows(input: PaletteInput, order: Workspace[]): TerminalRow[] {
  return order.flatMap((w) =>
    shellCards(w).map((s) => terminalRow('shell', w, s.id, s.title, undefined, input.status(s.id)))
  )
}

function fileRows(input: PaletteInput, order: Workspace[]): FileRow[] {
  const files = input.files ?? {}
  return order.flatMap((w) =>
    (Object.hasOwn(files, w.id) ? files[w.id].tabs : []).map((tab) => ({
      kind: 'file' as const,
      workspaceId: w.id,
      tabId: tab.id,
      title: baseName(tab.id),
      workspaceName: w.name
    }))
  )
}

type KeymapAction = Exclude<
  PaletteAction['id'],
  | 'moveCard'
  | 'newCard'
  | 'editDescription'
  | 'newWorkspace'
  | 'theme'
  | 'appTheme'
  | 'switchWorkspace'
  | 'workspaceView'
  | 'agentSetup'
  | 'messageBoard'
  | 'architecture'
  | 'gitView'
  | 'sidebarLayout'
  | 'orchestratorNewConversation'
  | 'saveFile'
  | 'closeTab'
  | 'markdownMode'
  | 'toggleWrap'
  | 'openInEditor'
>

/** A row for an action with a configurable shortcut, labelled as Settings labels it. */
function keymapRow(id: KeymapAction, keymap: Keymap): ActionRow {
  return { kind: 'action', action: { id }, label: SHORTCUT_LABELS[id], shortcut: keymap[id] }
}

function viewRows(input: PaletteInput, view: OpenView): ActionRow[] {
  const { keymap } = input
  const rows = [keymapRow('back', keymap)]
  if (view.running && view.paneCount < MAX_PANES) {
    rows.push(keymapRow('splitRight', keymap), keymapRow('splitDown', keymap))
  }
  if (view.extraPaneFocused) rows.push(keymapRow('closePane', keymap))
  if (view.running) rows.push(keymapRow('closeCard', keymap))
  rows.push(keymapRow('togglePanel', keymap))
  if (view.focusedPaneHasScreen) {
    rows.push(keymapRow('find', keymap), keymapRow('copyCommandOutput', keymap))
  }
  // Whenever the view has panes to zoom, or is zoomed (#48 D7).
  if (view.paneCount > 1 || view.zoomed) rows.push(keymapRow('zoomPane', keymap))
  if (view.paneCount > 1) {
    rows.push(
      keymapRow('focusNextPane', keymap),
      keymapRow('focusPreviousPane', keymap),
      keymapRow('equalizePanes', keymap)
    )
  }
  // A card or shell open here goes to its own window (#53 D6).
  rows.push(keymapRow('openInWindow', keymap))
  if (view.kind !== 'card') return rows
  const workspace = input.state.workspaces.find((w) => w.id === view.workspaceId)
  const card = workspace?.cards.find((c) => c.id === view.cardId)
  // The open card has no menu (#31 D1): it is renamed and its description edited from here (#69 D4).
  if (card) {
    rows.push(
      { ...keymapRow('renameCard', keymap), label: 'Rename card…' },
      { kind: 'action', action: { id: 'editDescription' }, label: 'Edit description…' }
    )
  }
  // The grid view shows no columns, so it offers no moves between them.
  if (!workspace || !card || workspaceView(workspace, input.defaultView) === 'grid') return rows
  for (const column of workspace.columns) {
    if (column.id === card.columnId) continue
    rows.push({
      kind: 'action',
      action: { id: 'moveCard', columnId: column.id },
      label: `Move card to ${column.name}`
    })
  }
  return rows
}

/**
 * The file editor's rows (#83 D14, D15): Back, the tab in front's save, close, Markdown mode, Wrap
 * and Open in <editor>, then Toggle panel and, for text, Find. Save is Mod+S, fixed (D12); Close
 * tab is Close pane's shortcut.
 */
function editorRows(input: PaletteInput, editor: EditorViewInput): ActionRow[] {
  const { keymap } = input
  const mod = input.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  const action = (a: PaletteAction, label: string, shortcut?: string): ActionRow => ({
    kind: 'action',
    action: a,
    label,
    ...(shortcut !== undefined && { shortcut })
  })
  const rows = [
    keymapRow('back', keymap),
    action({ id: 'saveFile' }, 'Save file', `${mod}+S`),
    action({ id: 'closeTab' }, 'Close tab', keymap.closePane)
  ]
  if (editor.markdown !== null) {
    const other = editor.markdown === 'preview' ? 'edit' : 'preview'
    rows.push(
      action(
        { id: 'markdownMode', mode: other },
        other === 'edit' ? 'Markdown: Edit' : 'Markdown: Preview'
      )
    )
  }
  rows.push(
    action({ id: 'toggleWrap' }, 'Toggle wrap'),
    action({ id: 'openInEditor' }, openInEditorLabel(input.externalEditor ?? 'vscode')),
    keymapRow('togglePanel', keymap)
  )
  if (editor.text) rows.push(keymapRow('find', keymap))
  return rows
}

function actionRows(input: PaletteInput): ActionRow[] {
  const { state, keymap, view } = input
  const hasActive = state.workspaces.some((w) => w.id === state.activeId)
  // On the board the panel toggles too, as in a card (#57 D4). Agent setup shows no panel, and
  // goes back to the board as a card does (#68 D3).
  const rows = view
    ? viewRows(input, view)
    : hasActive && input.editor
      ? editorRows(input, input.editor)
      : hasActive && (input.messageBoard || input.architecture || input.git)
        ? // The Message board goes back to the board, its side panel beside it (#85 D17).
          [keymapRow('back', keymap), keymapRow('togglePanel', keymap)]
        : hasActive
          ? [keymapRow(input.agentSetup ? 'back' : 'togglePanel', keymap)]
          : []
  if (hasActive) {
    rows.push({ kind: 'action', action: { id: 'newCard' }, label: 'New card' })
    rows.push(keymapRow('openShell', keymap))
  }
  // The active workspace's Orchestrator, while it has one (#81 D5, D10).
  if (hasActive && input.orchestrator) {
    rows.push(keymapRow('openOrchestrator', keymap))
    if (input.orchestrator.conversation) {
      rows.push({
        kind: 'action',
        action: { id: 'orchestratorNewConversation' },
        label: 'Orchestrator: New conversation'
      })
    }
  }
  // Only when the Next waiting card shortcut would open something (#41 D7).
  if (nextWaitingCard(input.waiting, view?.cardId ?? null, state.workspaces)) {
    rows.push(keymapRow('nextWaiting', keymap))
  }
  // The other view for the active workspace, as its Edit dialog's View sets it.
  const active = state.workspaces.find((w) => w.id === state.activeId)
  if (active) {
    const other: WorkspaceView =
      workspaceView(active, input.defaultView) === 'grid' ? 'kanban' : 'grid'
    rows.push({
      kind: 'action',
      action: { id: 'workspaceView', view: other },
      label: other === 'grid' ? 'View: Grid' : 'View: Kanban'
    })
  }
  // The other sidebar layout, beside the View row, as Settings' radio sets it (#79 D1).
  const layout: SidebarLayout = input.sidebarLayout === 'split' ? 'nested' : 'split'
  rows.push({
    kind: 'action',
    action: { id: 'sidebarLayout', layout },
    label: layout === 'split' ? 'Sidebar: Split' : 'Sidebar: Nested'
  })
  rows.push({ kind: 'action', action: { id: 'newWorkspace' }, label: 'New workspace' })
  // The active workspace's Agent setup page, unless it is in front (#68 D2).
  if (active && !input.agentSetup) {
    rows.push({ kind: 'action', action: { id: 'agentSetup' }, label: 'Agent setup' })
  }
  // The active workspace's Message board, unless it is in front (#85 D16).
  if (active && !input.messageBoard) {
    rows.push({ kind: 'action', action: { id: 'messageBoard' }, label: 'Message board' })
  }
  // The active local workspace's architecture diagram, unless it is in front.
  if (active && active.host === undefined && !input.architecture) {
    rows.push({ kind: 'action', action: { id: 'architecture' }, label: 'Architecture diagram' })
  }
  // Its Git view, unless that is in front.
  if (active && active.host === undefined && !input.git) {
    rows.push({ kind: 'action', action: { id: 'gitView' }, label: 'Git' })
  }
  rows.push(keymapRow('settings', keymap))
  for (const theme of THEME_ORDER) {
    if (theme === input.theme) continue
    rows.push({
      kind: 'action',
      action: { id: 'theme', theme },
      label: `Theme: ${THEME_LABELS[theme]}`
    })
  }
  // Every app theme but the current one, beside the Theme rows (#64 D9).
  for (const { id, name } of APP_THEMES) {
    if (id === input.appTheme) continue
    rows.push({
      kind: 'action',
      action: { id: 'appTheme', appTheme: id },
      label: `App theme: ${name}`
    })
  }
  const mod = input.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  state.workspaces.forEach((w, index) => {
    if (w.id === state.activeId) return
    rows.push({
      kind: 'action',
      action: { id: 'switchWorkspace', workspaceId: w.id },
      label: `Switch to workspace ${w.name}`,
      ...(index < WORKSPACE_SHORTCUTS && { shortcut: `${mod}+${index + 1}` })
    })
  })
  return rows
}

/** Every row of the palette with an empty query, in D5's order. */
export function paletteItems(input: PaletteInput): PaletteItems {
  const order = workspaceOrder(input.state)
  return {
    cards: cardRows(input, order),
    shells: shellRows(input, order),
    files: fileRows(input, order),
    actions: actionRows(input)
  }
}

/** A card or shell row's searchable text (D3): title, workspace, branch, status and activity. */
function searchableText(row: TerminalRow): string {
  return [row.title, row.workspaceName, row.branch, row.statusLabel, row.activityText]
    .filter((part) => part !== undefined)
    .join(' ')
}

function filterRows<T>(rows: T[], query: string, text: (row: T) => [string, string]): T[] {
  const scored: { row: T; score: number }[] = []
  for (const row of rows) {
    const [searchable, primary] = text(row)
    const score = matchScore(query, searchable, primary)
    if (score !== null) scored.push({ row, score })
  }
  // Array sort is stable: ties keep D5's order.
  return scored.sort((a, b) => b.score - a.score).map((s) => s.row)
}

/**
 * The rows matching `query` (D4): every row for a blank query, as given; else only matching rows,
 * each section sorted by score with ties in their given order. Sections keep D2's order.
 */
export function filterPalette(items: PaletteItems, query: string): PaletteItems {
  if (!query.trim()) return items
  const terminal = (row: TerminalRow): [string, string] => [searchableText(row), row.title]
  return {
    cards: filterRows(items.cards, query, terminal),
    shells: filterRows(items.shells, query, terminal),
    files: filterRows(items.files, query, (row) => [
      `${row.title} ${row.workspaceName}`,
      row.title
    ]),
    actions: filterRows(items.actions, query, (row) => [row.label, row.label])
  }
}

/**
 * What `board palette` leaves out (#81 D23): the rows acting on the open card or pane, and the
 * file editor's view rows (#83 D15). Card, shell and file rows are left out too (`board open`
 * covers the first two).
 */
const OPEN_VIEW_ACTIONS: ReadonlySet<PaletteAction['id']> = new Set<PaletteAction['id']>([
  'back',
  'splitRight',
  'splitDown',
  'closePane',
  'closeCard',
  'find',
  'copyCommandOutput',
  'moveCard',
  'zoomPane',
  'focusNextPane',
  'focusPreviousPane',
  'equalizePanes',
  'renameCard',
  'openInWindow',
  'editDescription',
  'saveFile',
  'closeTab',
  'markdownMode',
  'toggleWrap',
  'openInEditor'
])

/** The Orchestrator's `board palette list` (#81 D23): `items`' action rows, in order, but D23's. */
export function orchestratorPaletteRows(items: PaletteItems): ActionRow[] {
  return items.actions.filter((row) => !OPEN_VIEW_ACTIONS.has(row.action.id))
}

/** The row `board palette run` runs (#81 D23): its label equal to `label`'s, trimmed, in any case. */
export function findPaletteRow(rows: readonly ActionRow[], label: string): ActionRow | undefined {
  const wanted = label.trim().toLowerCase()
  if (!wanted) return undefined
  return rows.find((row) => row.label.toLowerCase() === wanted)
}
